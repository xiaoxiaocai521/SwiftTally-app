//go:build backupdrill

package httpapi

// 只由 scripts/verify-recovery.mjs 在无宿主端口、无宿主挂载的临时容器内运行。
// 不接受部署 DSN，不使用 SMTP，不把归档、口令和解密文件带出容器。
import (
	"archive/zip"
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"filippo.io/age"
	"github.com/lib/pq"

	"github.com/2892862085/SwiftTally-app/backend/internal/service"
	"github.com/2892862085/SwiftTally-app/backend/internal/storage"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

const drillSource = "postgres://postgres@127.0.0.1/swift_drill_source?sslmode=disable"
const drillRestore = "postgres://postgres@restore/swift_drill_restore?sslmode=disable"
const drillClean = "postgres://postgres@restore/swift_drill_clean?sslmode=disable"

func emptyDrillDB(t *testing.T, url string) *store.DB {
	t.Helper()
	db, err := store.NewDB("postgres", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	var n int
	if err = db.QueryRow(`SELECT count(*) FROM pg_class c JOIN pg_namespace ns ON ns.oid=c.relnamespace WHERE ns.nspname='public'`).Scan(&n); err != nil || n != 0 {
		t.Fatal("演练库必须为空", err, n)
	}
	return db
}

func drillValue(t *testing.T, db *store.DB, query string, args ...any) string {
	t.Helper()
	var v string
	if err := db.QueryRow(query, args...).Scan(&v); err != nil {
		t.Fatal(err)
	}
	return v
}

func drillMigrate(t *testing.T, dsn, dir string) {
	t.Helper()
	cmd := exec.CommandContext(t.Context(), "/tmp/drill/migrate", "-create=false", "-dir", dir)
	cmd.Env = append(os.Environ(), "ST_DB_DSN="+dsn)
	log, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("migrate: %v\n%s", err, log)
	}
	lines := strings.Split(strings.TrimSpace(string(log)), "\n")
	t.Log(lines[len(lines)-1])
}

func drillSchema(t *testing.T, db *store.DB) string {
	t.Helper()
	return drillValue(t, db, `SELECT string_agg(item,E'\n' ORDER BY item) FROM (
		SELECT concat_ws(':','column',table_name,column_name,data_type,is_nullable,column_default) item FROM information_schema.columns WHERE table_schema='public'
		UNION ALL SELECT 'index:'||indexdef FROM pg_indexes WHERE schemaname='public'
		UNION ALL SELECT 'constraint:'||conrelid::regclass::text||':'||pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace='public'::regnamespace
		UNION ALL SELECT 'trigger:'||pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
		UNION ALL SELECT 'function:'||pg_get_functiondef(oid) FROM pg_proc WHERE pronamespace='public'::regnamespace
		UNION ALL SELECT 'view:'||viewname||':'||definition FROM pg_views WHERE schemaname='public'
	) defs`)
}

func drillSnapshot(t *testing.T, db *store.DB) map[string][32]byte {
	t.Helper()
	names := drillValue(t, db, `SELECT string_agg(tablename,',' ORDER BY tablename) FROM pg_tables WHERE schemaname='public'`)
	out := map[string][32]byte{}
	for _, name := range strings.Split(names, ",") {
		switch name {
		case "sessions", "login_challenges", "signup_codes", "signup_puzzles", "signup_limits", "agent_documents", "email_backup":
			continue
		}
		rows := drillValue(t, db, `SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]')::text FROM public.`+pq.QuoteIdentifier(name)+` r`)
		out[name] = sha256.Sum256([]byte(rows))
	}
	return out
}

func checkDrillLedger(t *testing.T, db *store.DB, account string) {
	t.Helper()
	got := drillValue(t, db, `SELECT concat_ws(',',a.baseline_minor+t.delta_minor,
		a.baseline_minor+t.delta_minor-(SELECT sum(reserved_minor) FROM reservations WHERE account_id=a.id),
		(SELECT count(*) FROM entries WHERE book_id=a.book_id),
		(SELECT sum(delta_minor) FROM movements WHERE account_id=a.id),
		(SELECT count(*) FROM planner_items WHERE kind='date' AND data->>'wish'='true' AND cardinality(likes)=2),
		(SELECT count(*) FROM attachments WHERE state='ready'),
		(SELECT count(*) FROM goal_savings_plans))
		FROM accounts a JOIN account_totals t ON t.account_id=a.id AND t.book_id=a.book_id WHERE a.id=$1`, account)
	if got != "93000,73000,2,-7000,1,1,1" {
		t.Fatal("账务或附件不一致", got)
	}
	t.Log("余额分,自由余额分,流水数,净变动分,双方心愿,已完成附件,存钱计划:", got)
}

func TestBackupRecoveryDrill(t *testing.T) {
	if os.Getenv("ST_ISOLATED_DRILL") != "yes" {
		t.Fatal("仅允许在隔离的演练容器中运行")
	}
	source := emptyDrillDB(t, drillSource)
	target := emptyDrillDB(t, drillRestore)
	clean := emptyDrillDB(t, drillClean)
	if drillValue(t, source, "SELECT system_identifier FROM pg_control_system()") == drillValue(t, target, "SELECT system_identifier FROM pg_control_system()") {
		t.Fatal("备份和恢复必须使用不同实例")
	}
	t.Setenv("ST_DB_DSN", drillSource)
	t.Setenv("ST_BACKUP_PASSWORD", rand.Text()+rand.Text())
	t.Setenv("ST_SETTINGS_KEY", rand.Text()+rand.Text())
	drillMigrate(t, drillSource, "/tmp/drill/legacy")
	if drillValue(t, source, "SELECT count(*) FROM schema_migrations") != "16" {
		t.Fatal("不是 0.2.4 基线")
	}
	s := NewServer(service.NewLedger(source), service.NewAuth(source), source, false)
	var err error
	s.Storage, err = storage.New(t.TempDir(), "http://127.0.0.1/storage", []byte(rand.Text()))
	if err != nil {
		t.Fatal(err)
	}
	h := s.Handler(true)
	a, b := newPlannerClient(t, h, "restore-a"), newPlannerClient(t, h, "restore-b")
	book := a.session.DefaultBookID
	base := "/api/v1/books/" + book + "/"
	execSQL := func(query string, args ...any) {
		t.Helper()
		if _, err := source.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	execSQL(`INSERT INTO books(id,kind,name,owner_id) VALUES('pair','pair','演练共同本',$1)`, a.session.User.ID)
	execSQL(`INSERT INTO members(id,book_id,user_id,role) VALUES('ma','pair',$1,'owner'),('mb','pair',$2,'partner')`, a.session.User.ID, b.session.User.ID)
	wish := pairBase + "planner/date-12345678"
	v := a.call(t, "PUT", wish, `{"title":"海边散步","wish":true,"budget_minor":20000}`, 0, 200).Version
	v = b.call(t, "PUT", wish+"/like", `{"liked":true}`, v, 200).Version
	account := drillValue(t, source, `UPDATE accounts SET baseline_minor=100000 WHERE id=(
		SELECT id FROM accounts WHERE book_id=$1 AND class='ordinary' LIMIT 1) RETURNING id`, book)
	e := a.call(t, "POST", base+"entries", fmt.Sprintf(`{"kind":"expense","amount_minor":10000,"occurred_at":"2025-01-30T12:00:00+08:00","merchant":"渡船","currency":"CNY","account_id":%q,"new_category":{"name":"旅行"}}`, account), -1, 201)
	a.call(t, "POST", base+"entries/"+e.ID+"/refunds", fmt.Sprintf(`{"amount_minor":3000,"currency":"CNY","account_id":%q,"occurred_at":"2025-02-01T10:00:00+08:00"}`, account), 1, 201)
	goal := a.call(t, "POST", base+"goals", `{"name":"看海","mode":"saving","target_minor":50000}`, -1, 201)
	a.call(t, "POST", base+"goals/"+goal.ID+"/events", fmt.Sprintf(`{"type":"reserve","account_id":%q,"amount_minor":20000}`, account), 1, 201)
	a.call(t, "PUT", base+"goals/"+goal.ID+"/savings-plan", `{"mode":1,"payday":10,"dates":["2028-01-10","2028-02-10"],"amounts_minor":[15000,15000],"saved_minor":20000,"skipped":["2028-01-10"]}`, 0, 200)
	photo := tripTestJPEG(t, 240)
	object := "att/" + book + "/fixture"
	if _, err = s.Storage.Put(object, bytes.NewReader(photo)); err != nil {
		t.Fatal(err)
	}
	execSQL(`INSERT INTO attachments(id,book_id,owner_id,object_key,filename,mime_type,size_bytes,state,entry_id)
		VALUES ('fixture',$1,$2,$3,'样例.jpg','image/jpeg',$4,'ready',$5),
		       ('unfinished',$1,$2,'att/unfinished','未上传.jpg','image/jpeg',0,'pending',NULL)`, book, a.session.User.ID, object, len(photo), e.ID)
	checkDrillLedger(t, source, account)
	drillMigrate(t, drillSource, "/tmp/drill/migrations")
	drillMigrate(t, drillSource, "/tmp/drill/migrations")
	drillMigrate(t, drillClean, "/tmp/drill/migrations")
	if drillSchema(t, source) != drillSchema(t, clean) {
		t.Fatal("升级与全新安装的结构不同")
	}
	t.Log("升级与全新安装结构相同，迁移文件数:", drillValue(t, source, "SELECT count(*) FROM schema_migrations"))
	checkDrillLedger(t, source, account)
	a.call(t, "POST", pairGoals, fmt.Sprintf(`{"name":"海边散步","target_minor":20000,"mode":"saving","pledge_percent":60,"wish":{"id":"date-12345678","version":%d}}`, v), -1, 202)
	a.call(t, "PUT", base+"purchase-reviews/"+e.ID, `{"entry_version":1,"net_minor":7000,"rating":"worth"}`, 0, 200)
	a.call(t, "PUT", base+"cat-home", `{"name":"小栗子","collar":"bow","mat":"sky","furniture":"books"}`, 0, 200)
	trip := base + "trips/" + a.call(t, "POST", base+"trips", tripData, 0, 200).ID
	a.call(t, "PUT", trip+"/entries/"+e.ID, tripLink, 1, 200)
	a.call(t, "POST", trip+"/photos", tripTestPhoto(photo), 2, 200)
	if drillValue(t, source, "SELECT count(*) FROM sessions") == "0" {
		t.Fatal("未生成测试会话")
	}
	before := drillSnapshot(t, source)
	archive, err := s.backupArchive(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasPrefix(archive, []byte("age-encryption.org/v1")) {
		t.Fatal("归档未加密")
	}
	identity, err := age.NewScryptIdentity(backupPassword())
	if err != nil {
		t.Fatal(err)
	}
	clear, err := age.Decrypt(bytes.NewReader(archive), identity)
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(clear)
	if err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || len(zr.File) != 2 {
		t.Fatal("归档应仅含数据库与就绪附件", err)
	}
	out, err := storage.New(t.TempDir(), "http://127.0.0.1/storage", []byte(rand.Text()))
	if err != nil {
		t.Fatal(err)
	}
	var dump []byte
	for _, f := range zr.File {
		reader, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		switch f.Name {
		case "database.dump":
			dump, err = io.ReadAll(reader)
		case object:
			_, err = out.Put(object, reader)
		default:
			t.Fatal("意外的归档文件", filepath.Base(f.Name))
		}
		reader.Close()
		if err != nil {
			t.Fatal(err)
		}
	}
	if !bytes.HasPrefix(dump, []byte("PGDMP")) {
		t.Fatal("缺少 pg_dump 数据")
	}
	t.Logf("age 加密归档 %d B，pg_dump %d B，独立实例恢复中", len(archive), len(dump))
	restore := exec.CommandContext(t.Context(), "pg_restore", "--no-password", "--no-owner", "--no-privileges", "--exit-on-error", "--single-transaction", "--dbname="+drillRestore)
	restore.Stdin = bytes.NewReader(dump)
	if log, err := restore.CombinedOutput(); err != nil {
		t.Fatalf("restore: %v %s", err, log)
	}
	if drillSchema(t, target) != drillSchema(t, clean) {
		t.Fatal("恢复后结构不符")
	}
	checkDrillLedger(t, target, account)
	after := drillSnapshot(t, target)
	if len(before) != len(after) {
		t.Fatal("恢复表数不符")
	}
	for name, hash := range before {
		if after[name] != hash {
			t.Fatalf("恢复内容不同: %s", name)
		}
	}
	for _, table := range []string{"sessions", "signup_codes", "signup_puzzles", "signup_limits", "login_challenges", "agent_documents", "email_backup"} {
		if drillValue(t, target, "SELECT count(*) FROM "+pq.QuoteIdentifier(table)) != "0" {
			t.Fatal("不应还原的临时数据", table)
		}
	}
	f, err := out.Open(object)
	if err != nil {
		t.Fatal(err)
	}
	restored, err := io.ReadAll(f)
	f.Close()
	if err != nil || !bytes.Equal(restored, photo) {
		t.Fatal("还原附件字节不一致")
	}
	recovered := NewServer(service.NewLedger(target), service.NewAuth(target), target, false)
	recovered.Storage = out
	old := a
	old.h = recovered.Handler(true)
	if old.request("GET", base+"accounts", "", -1, "").Code != 401 {
		t.Fatal("旧会话仍然有效")
	}
	var rows []json.RawMessage
	if json.Unmarshal([]byte(drillValue(t, target, `SELECT json_agg(p) FROM trip_photos p`)), &rows) != nil || len(rows) != 1 {
		t.Fatal("旅行缩略图丢失")
	}
	t.Logf("一致: %d 张持久表，附件 %d B，附件 SHA256=%x，旅行图 1 张，旧会话已失效", len(after), len(restored), sha256.Sum256(restored))
}
