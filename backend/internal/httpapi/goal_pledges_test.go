package httpapi

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

const pairGoals = pairBase + "goals"
const pairApprovals = pairBase + "approvals"

func readPledgeJSON(t *testing.T, client plannerClient, path string) map[string]any {
	t.Helper()
	w := client.request("GET", path, "", -1, "")
	var data map[string]any
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &data) != nil {
		t.Fatalf("%s: %d %s", path, w.Code, w.Body)
	}
	return data
}

func TestGoalPledgeApproval(t *testing.T) {
	db, a, b := planningPair(t)
	const body = `{"name":"看海","mode":"saving","target_minor":500000,"pledge_percent":60}`
	key := store.NewID("test")
	w := a.request("POST", pairGoals, body, -1, key)
	var approval struct {
		ID       string
		GoalID   string `json:"subject_id"`
		Reviewer string `json:"reviewer_id"`
		Summary  string
	}
	if w.Code != 202 || json.Unmarshal(w.Body.Bytes(), &approval) != nil || approval.ID == "" || approval.GoalID == "" ||
		approval.Reviewer != b.session.User.ID || !strings.Contains(approval.Summary, "3000.00") || !strings.Contains(approval.Summary, "2000.00") {
		t.Fatal("missing pledge proposal", w.Code, w.Body)
	}
	replay := a.request("POST", pairGoals, body, -1, key)
	if replay.Code != 202 || !strings.Contains(replay.Body.String(), approval.ID) {
		t.Fatal("duplicate creation", replay.Code, replay.Body)
	}
	goals := readPledgeJSON(t, b, pairGoals)["items"].([]any)
	aprs := readPledgeJSON(t, b, pairApprovals+"?status=pending")["items"].([]any)
	if len(goals) != 1 || len(aprs) != 1 || aprs[0].(map[string]any)["id"] != approval.ID {
		t.Fatalf("goals: %+v, approvals: %+v", goals, aprs)
	}
	goalPath := pairGoals + "/" + approval.GoalID
	decide := pairApprovals + "/" + approval.ID + "/decide"
	const yes = `{"decision":"approve"}`
	const put = `{"type":"declare","amount_minor":5000,"occurred_at":"2026-01-01T12:00:00+08:00"}`
	const release = `{"type":"release","amount_minor":1500,"occurred_at":"2026-01-02T12:00:00+08:00"}`
	pending := goals[0].(map[string]any)
	if pending["state"] != "pending" || pending["my_pledge_minor"] != 200000.0 ||
		pending["published_pledge_minor"] != 0.0 || pending["pledge_status"] != "pending" {
		t.Fatal(pending)
	}
	a.call(t, "POST", decide, yes, 1, 403)
	b.call(t, "POST", decide, yes, 2, 409)
	for _, patch := range []string{`{"state":"active"}`, `{"state":"paused"}`, `{"target_minor":10}`} {
		a.call(t, "PUT", goalPath, patch, 1, 422)
	}
	a.call(t, "POST", goalPath+"/events", put, 1, 422)
	b.call(t, "POST", decide, yes, 1, 200)
	b.call(t, "POST", decide, yes, 1, 409)
	for i, client := range []plannerClient{a, b} {
		g := readPledgeJSON(t, client, goalPath)
		if g["state"] != "active" || g["version"] != 2.0 || g["pledge_status"] != "approved" ||
			g["my_pledge_minor"] != []float64{300000, 200000}[i] || g["partner_pledge_minor"] != []float64{200000, 300000}[i] ||
			g["my_pledge_percent"] != []float64{60, 40}[i] || g["reserved_minor"] != 0.0 || g["published_pledge_minor"] != 500000.0 {
			t.Fatalf("reader %d: %+v", i, g)
		}
	}
	b.call(t, "PUT", goalPath, `{"target_minor":1234}`, 2, 422)
	a.call(t, "POST", goalPath+"/events", put, 2, 201)
	b.call(t, "POST", goalPath+"/events", release, 3, 422)
	a.call(t, "POST", goalPath+"/events", release, 3, 201)
	if g := readPledgeJSON(t, b, goalPath); g["reserved_minor"] != 3500.0 {
		t.Fatal(g)
	}
	for i, client := range []plannerClient{a, b} {
		for _, raw := range readPledgeJSON(t, client, goalPath+"/events")["items"].([]any) {
			ev := raw.(map[string]any)
			if ev["is_mine"] != (i == 0) || ev["account_id"] != nil {
				t.Fatal(ev)
			}
		}
	}
	var version int
	if err := db.QueryRow("SELECT version FROM goals WHERE id=$1", approval.GoalID).Scan(&version); err != nil || version != 4 {
		t.Fatal("unexpected goal version", version, err)
	}
}

func TestGoalPledgeBoundaries(t *testing.T) {
	db, a, b := planningPair(t)
	const body = `{"name":"分摊","mode":"saving","target_minor":101,"pledge_percent":%d}`
	for _, percent := range []int{-1, 101} {
		a.call(t, "POST", pairGoals, fmt.Sprintf(body, percent), -1, 422)
	}
	a.call(t, "POST", "/api/v1/books/"+a.session.DefaultBookID+"/goals", fmt.Sprintf(body, 50), -1, 422)
	a.call(t, "POST", pairGoals, `{"name":"上限","mode":"spending","target_minor":0,"cap_minor":1200,"pledge_percent":50}`, -1, 422)
	for _, tt := range []struct{ percent, mine int }{{0, 0}, {100, 101}, {50, 51}} {
		proposal := b.call(t, "POST", pairGoals, fmt.Sprintf(body, tt.percent), -1, 202)
		apr := pairApprovals + "/" + proposal.ID
		path := pairGoals + "/" + readPledgeJSON(t, a, apr)["subject_id"].(string)
		mine, other := readPledgeJSON(t, b, path), readPledgeJSON(t, a, path)
		if mine["my_pledge_minor"] != float64(tt.mine) || other["my_pledge_minor"] != float64(101-tt.mine) ||
			mine["my_pledge_percent"] != float64(tt.percent) {
			t.Fatal(tt, mine, other)
		}
		want := "rejected"
		if tt.percent == 50 {
			want = "expired"
			if _, err := db.Exec("UPDATE approvals SET expires_at=now()-interval '1 minute' WHERE id=$1", proposal.ID); err != nil {
				t.Fatal(err)
			}
			a.call(t, "POST", apr+"/decide", `{"decision":"approve"}`, 1, 409)
		} else {
			a.call(t, "POST", apr+"/decide", `{"decision":"reject"}`, 1, 200)
		}
		g := readPledgeJSON(t, b, path)
		if g["state"] != "archived" || g["pledge_status"] != want || g["published_pledge_minor"] != 0.0 {
			t.Fatal(g)
		}
		b.call(t, "PUT", path, `{"state":"active"}`, int64(g["version"].(float64)), 422)
	}
	if pending := readPledgeJSON(t, a, pairApprovals+"?status=pending")["items"].([]any); len(pending) != 0 {
		t.Fatal("old requests still pending", pending)
	}
	noPledge := a.call(t, "POST", pairGoals, `{"name":"原有目标","mode":"saving","target_minor":50000}`, -1, 201)
	if g := readPledgeJSON(t, b, pairGoals+"/"+noPledge.ID); g["state"] != "active" || g["my_pledge_minor"] != nil || g["my_pledge_percent"] != nil {
		t.Fatal(g)
	}
	private := a.call(t, "POST", pairGoals, `{"name":"旧接口","mode":"saving","target_minor":50000,"pledge_minor":12345}`, -1, 202)
	pr := readPledgeJSON(t, b, pairApprovals+"/"+private.ID)
	b.call(t, "POST", pairApprovals+"/"+private.ID+"/decide", `{"decision":"approve"}`, 1, 200)
	if g := readPledgeJSON(t, b, pairGoals+"/"+pr["subject_id"].(string)); g["my_pledge_minor"] != nil || g["partner_pledge_minor"] != nil || g["published_pledge_minor"] != 0.0 || strings.Contains(pr["summary"].(string), "123.45") {
		t.Fatal("private legacy pledge leaked", g, pr)
	}
	if _, err := db.Exec("UPDATE members SET state='left' WHERE id='mb'"); err != nil {
		t.Fatal(err)
	}
	a.call(t, "POST", pairGoals, fmt.Sprintf(body, 50), -1, 422)
}

func TestGoalPledgeSingleDecisionAndHistory(t *testing.T) {
	db, a, b := planningPair(t)
	proposal := a.call(t, "POST", pairGoals, `{"name":"看海","mode":"saving","target_minor":900,"pledge_percent":60}`, -1, 202)
	approval := pairApprovals + "/" + proposal.ID
	id := readPledgeJSON(t, b, approval)["subject_id"].(string)
	// 两个客户端同时确认时，只有一个版本能成功，不能重复记入公开承诺。
	results := make(chan int, 2)
	for range 2 {
		go func() { results <- b.request("POST", approval+"/decide", `{"decision":"approve"}`, 1, "").Code }()
	}
	if x, y := <-results, <-results; !(x == 200 && y == 409 || x == 409 && y == 200) {
		t.Fatal("concurrent approval unexpectedly handled", x, y)
	}
	if g := readPledgeJSON(t, a, pairGoals+"/"+id); g["published_pledge_minor"] != 900.0 || g["version"] != 2.0 {
		t.Fatal(g)
	}
	// 发生时间完全相同，仍应连续翻页并且无重复、无遗漏。
	if _, err := db.Exec(`INSERT INTO goal_events(id,book_id,goal_id,member_id,type,delta_minor,created_at)
		SELECT 'ev_'||n,'pair',$1,'ma','declare',1,now() FROM generate_series(10,44) n`, id); err != nil {
		t.Fatal(err)
	}
	path := pairGoals + "/" + id + "/events"
	page := readPledgeJSON(t, b, path)
	next, ok := page["next_cursor"].(string)
	if !ok || next == "" || len(page["items"].([]any)) != 30 {
		t.Fatal("missing continuation")
	}
	q := "?cursor=" + url.QueryEscape(next)
	last := readPledgeJSON(t, b, path+q)
	events := append(page["items"].([]any), last["items"].([]any)...)
	if len(events) != 35 || last["next_cursor"] != nil {
		t.Fatal("wrong history length or continuation", last)
	}
	for i, raw := range events {
		if raw.(map[string]any)["id"] != fmt.Sprintf("ev_%d", 44-i) {
			t.Fatal("out of order or missing", i, raw)
		}
	}
	a.call(t, "GET", path+q, "", -1, 409)
}

func TestGoalPersonalRelease(t *testing.T) {
	db, a, _ := planningPair(t)
	book := a.session.DefaultBookID
	base := "/api/v1/books/" + book + "/"
	goal := a.call(t, "POST", base+"goals", `{"name":"旅行","mode":"saving","target_minor":800}`, -1, 201)
	path := base + "goals/" + goal.ID
	var account string
	if err := db.QueryRow(`UPDATE accounts SET baseline_minor=500 WHERE id=(
		SELECT id FROM accounts WHERE book_id=$1 ORDER BY id LIMIT 1) RETURNING id`, book).Scan(&account); err != nil {
		t.Fatal(err)
	}
	event := func(kind string, amount int) string {
		return fmt.Sprintf(`{"type":%q,"amount_minor":%d,"account_id":%q,"occurred_at":"2026-01-01T00:00:00+08:00"}`, kind, amount, account)
	}
	a.call(t, "POST", path+"/events", event("declare", 500), 1, 422)
	a.call(t, "POST", path+"/events", event("reserve", 500), 1, 201)
	a.call(t, "POST", path+"/events", event("release", 300), 2, 201)
	if goal := readPledgeJSON(t, a, path); goal["reserved_minor"] != 200.0 {
		t.Fatal("incorrect reserved total", goal)
	}
	if acc := readPledgeJSON(t, a, base+"accounts/"+account); acc["balance_minor"] != 500.0 || acc["free_minor"] != 300.0 {
		t.Fatal("incorrect free balance", acc)
	}
	a.call(t, "POST", path+"/events", event("release", 201), 3, 422)
	a.call(t, "POST", path+"/events", event("reserve", 301), 3, 422)
	a.call(t, "POST", path+"/events", event("reserve", 300), 3, 201)
}

func TestGoalPledgeLegacyMigration(t *testing.T) {
	const migration = "0015_goal_pledges.sql"
	db := migratedDB(t, migration)
	if _, err := db.Exec(`INSERT INTO users(id,email) VALUES ('a','a@test.example'),('b','b@test.example');
		INSERT INTO books(id,kind,name,owner_id) VALUES ('shared','pair','家庭','a');
		INSERT INTO members(id,book_id,user_id,role) VALUES ('ma','shared','a','owner'),('mb','shared','b','partner');
		INSERT INTO goals(id,book_id,name,mode,target_minor,state,created_by,version) VALUES
		    ('old','shared','旅行','saving',12000,'pending','b',3),
		    ('existing','shared','已有目标','saving',12000,'active','a',1);
		INSERT INTO goal_members(id,book_id,goal_id,member_id,pledge_minor) VALUES ('private','shared','old','mb',1234)`); err != nil {
		t.Fatal(err)
	}
	sql, err := os.ReadFile("../../migrations/" + migration)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(string(sql)); err != nil {
		t.Fatal(err)
	}
	var ok bool
	if err := db.QueryRow(`SELECT (SELECT COUNT(*) FROM approvals)=1 AND
		EXISTS(SELECT 1 FROM approvals WHERE subject_id='old' AND subject_version=3 AND
			initiator_id='b' AND reviewer_id='a' AND status='pending' AND summary NOT LIKE '%12.34%') AND
		EXISTS(SELECT 1 FROM goal_members WHERE id='private' AND NOT published AND pledge_percent IS NULL AND pledge_minor=1234)`).Scan(&ok); err != nil || !ok {
		t.Fatal("legacy private goal needs a real approval but no inferred public split", err)
	}
}
