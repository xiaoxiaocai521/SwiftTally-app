package httpapi

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"github.com/2892862085/SwiftTally-app/backend/internal/service"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

const sampleSavingsPlan = `{"mode":1,"payday":31,"dates":["2028-01-31","2028-02-29","2028-03-31"],"amounts_minor":[160,140,0],"saved_minor":100,"skipped":[]}`

func TestSavingsPlanValidation(t *testing.T) {
	check := func(body string, valid bool) {
		t.Helper()
		var p savingsPlan
		if !decodePlanner([]byte(body), &p) {
			if valid {
				t.Fatalf("could not decode: %s", body)
			}
			return
		}
		total, err := p.validate()
		if (err == nil) != valid || (valid && total != 300) {
			t.Fatalf("unexpected validation result: %d, %v for %s", total, err, body)
		}
	}
	check(sampleSavingsPlan, true)
	check(`{"mode":0,"payday":10,"dates":["2028-12-10","2029-01-10"],"amounts_minor":[100,200],"saved_minor":0,"skipped":["2029-01-10"]}`, true)
	for _, pair := range [][2]string{
		{`"mode":1,`, ""}, {`"mode":1`, `"mode":3`}, {`"payday":31`, `"payday":32`},
		{"2028-02-29", "2028-02-28"}, {"2028-03-31", "2028-05-31"}, {"2028-02-29", "2028-01-31"},
		{"160,140,0", "160,140"}, {"160,140,0", "0,0,0"}, {"140", "null"}, {"140", "-1"},
		{"140", "1000000000000"}, {"140", "2.5"}, {"100", "null"}, {"100", "-1"},
		{"[]", "null"}, {"[]", `["2028-04-30"]`}, {"[]", `["2028-01-31","2028-01-31"]`},
		{"[]", `[],"book_id":"other"`},
	} {
		check(strings.Replace(sampleSavingsPlan, pair[0], pair[1], 1), false)
	}
}

func TestSavingsPlanPersistence(t *testing.T) {
	db, a, b := planningPair(t)
	book := a.session.DefaultBookID
	base := "/api/v1/books/" + book + "/"
	list := base + "savings-plans"
	goal := a.call(t, "POST", base+"goals", `{"name":"旅行","mode":"saving","target_minor":400,"deadline":"2029-08-01"}`, -1, 201)
	path := base + "goals/" + goal.ID
	save := path + "/savings-plan"
	var account string
	if err := db.QueryRow(`UPDATE accounts SET baseline_minor=500 WHERE id=(
		SELECT id FROM accounts WHERE book_id=$1 ORDER BY id LIMIT 1) RETURNING id`, book).Scan(&account); err != nil {
		t.Fatal(err)
	}
	reserve := fmt.Sprintf(`{"type":"reserve","amount_minor":100,"account_id":%q,"occurred_at":"2026-01-01T00:00:00+08:00"}`, account)
	a.call(t, "POST", path+"/events", reserve, goal.Version, 201)
	meta := a.call(t, "GET", "/api/v1/books/"+book, "", -1, 200)
	check := func(version int, snapshot string) {
		t.Helper()
		// 通过全新服务实例读取，不能依赖首次提交时的进程或客户端状态。
		reader := a
		reader.h = NewServer(service.NewLedger(db), service.NewAuth(db), db, false).Handler(true)
		w := reader.request("GET", list, "", -1, "")
		want := `{"items":[]}`
		if snapshot != "" {
			want = fmt.Sprintf(`{"items":[{"goal_id":%q,"version":%d,%s]}`, goal.ID, version, snapshot[1:])
		}
		var gotData, wantData any
		if w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") ||
			json.Unmarshal(w.Body.Bytes(), &gotData) != nil || json.Unmarshal([]byte(want), &wantData) != nil || !reflect.DeepEqual(gotData, wantData) {
			t.Fatalf("GET: %d %s, want %s", w.Code, w.Body, want)
		}
	}
	check(0, "")
	a.call(t, "PUT", save, sampleSavingsPlan, -1, 400)
	a.call(t, "PUT", save, strings.Replace(sampleSavingsPlan, "160", "161", 1), 0, 422)
	a.call(t, "PUT", save, strings.Replace(sampleSavingsPlan, "100", "0", 1), 0, 409)
	a.call(t, "PUT", save, strings.Replace(sampleSavingsPlan, "2028-02-29", "2028-02-28", 1), 0, 422)

	key := store.NewID("save")
	first := a.request("PUT", save, sampleSavingsPlan, 0, key)
	replay := a.request("PUT", save, sampleSavingsPlan, 0, key)
	if first.Code != 200 || replay.Code != 200 || first.Body.String() != replay.Body.String() {
		t.Fatalf("save/replay: %d %s / %d %s", first.Code, first.Body, replay.Code, replay.Body)
	}
	check(1, sampleSavingsPlan)
	b.call(t, "GET", list, "", -1, 404)
	b.call(t, "PUT", save, sampleSavingsPlan, 1, 404)
	b.call(t, "PUT", "/api/v1/books/"+b.session.DefaultBookID+"/goals/"+goal.ID+"/savings-plan", sampleSavingsPlan, 0, 404)
	a.call(t, "GET", pairBase+"savings-plans", "", -1, 404)
	a.call(t, "PUT", pairBase+"goals/"+goal.ID+"/savings-plan", sampleSavingsPlan, 0, 404)

	skipped := strings.Replace(sampleSavingsPlan, "[]", `["2028-02-29"]`, 1)
	if w := a.request("PUT", save, skipped, 0, key); w.Code != 409 || !strings.Contains(w.Body.String(), "KEY_REUSED") {
		t.Fatal("idempotency key reused with different payload", w.Code, w.Body)
	}
	writes := make(chan int, 2)
	for range 2 {
		go func() { writes <- a.request("PUT", save, skipped, 1, "").Code }()
	}
	if x, y := <-writes, <-writes; !(x == 200 && y == 409 || x == 409 && y == 200) {
		t.Fatalf("two clients edited the same revision: %d, %d", x, y)
	}
	check(2, skipped)
	updated := a.call(t, "GET", "/api/v1/books/"+book, "", -1, 200)
	if updated.Version != meta.Version+2 || updated.BookSeq != meta.BookSeq {
		t.Fatalf("expected only book revisions to advance: version %d → %d, seq %d → %d",
			meta.Version, updated.Version, meta.BookSeq, updated.BookSeq)
	}
	var unchanged bool
	if err := db.QueryRow(`SELECT
		(SELECT count(*) FROM goal_events WHERE goal_id=$1)=1 AND
		(SELECT sum(reserved_minor) FROM reservations WHERE goal_id=$1)=100 AND
		NOT EXISTS(SELECT 1 FROM entries WHERE book_id=$2) AND
		NOT EXISTS(SELECT 1 FROM movements WHERE book_id=$2) AND
		(SELECT baseline_minor FROM accounts WHERE id=$3)=500`, goal.ID, book, account).Scan(&unchanged); err != nil || !unchanged {
		t.Fatal("adoption/skip mutated actual savings or balances", err)
	}

	// 期间已有新的真实预留：旧快照能撤销跳过，但不能用过期金额另存安排。
	a.call(t, "POST", path+"/events", reserve, goal.Version+1, 201)
	a.call(t, "PUT", save, strings.Replace(sampleSavingsPlan, "160", "60", 1), 2, 409)
	a.call(t, "PUT", save, sampleSavingsPlan, 2, 200)
	check(3, sampleSavingsPlan)
	fresh := strings.NewReplacer("160", "60", "100", "200").Replace(sampleSavingsPlan)
	a.call(t, "PUT", save, fresh, 3, 200)
	check(4, fresh)
	a.call(t, "PUT", path, `{"state":"paused"}`, goal.Version+2, 200)
	a.call(t, "PUT", save, fresh, 4, 422)
	check(4, fresh)
}
