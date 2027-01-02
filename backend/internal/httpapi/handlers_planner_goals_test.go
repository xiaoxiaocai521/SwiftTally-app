package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

func TestCoolingReservation(t *testing.T) {
	db, a, b := planningPair(t)
	book := a.session.DefaultBookID
	base := "/api/v1/books/" + book + "/"
	const cid = "cool-12345678"
	const quote = `{"title":"耳机","category":"数码","amount_minor":69900,"until":"2099-12-31","dismissed":false}`
	path := base + "planner/" + cid
	v := a.call(t, "PUT", path, quote, 0, 200).Version
	var account string
	if err := db.QueryRow(`UPDATE accounts SET baseline_minor=300000 WHERE id=(
		SELECT id FROM accounts WHERE book_id=$1 AND class='ordinary' LIMIT 1) RETURNING id`, book).Scan(&account); err != nil {
		t.Fatal(err)
	}
	goal := a.call(t, "POST", base+"goals", `{"name":"三亚旅行基金","mode":"saving","target_minor":500000}`, -1, 201)
	events := base + "goals/" + goal.ID + "/events"
	a.call(t, "POST", events, fmt.Sprintf(`{"type":"reserve","account_id":%q,"amount_minor":230000}`, account), 1, 201)
	payload := func(version, amount, free int64) string {
		return fmt.Sprintf(`{"type":"reserve","account_id":%q,"amount_minor":%d,"cooling":{"id":"cool-12345678","version":%d},"expected_free_minor":%d}`, account, amount, version, free)
	}
	a.call(t, "POST", events, payload(v, 200, 70000), 2, 422)
	v = a.call(t, "PUT", path, strings.Replace(quote, "false", "true", 1), v, 200).Version
	b.call(t, "POST", events, payload(v, 69900, 70000), 2, 404)
	a.call(t, "POST", events, payload(v-1, 69900, 70000), 2, 409)
	a.call(t, "POST", events, payload(v, 69900, 75000), 2, 409)
	a.call(t, "POST", events, payload(v, 69901, 70000), 2, 422)
	key := store.NewID("test")
	body := payload(v, 69900, 70000)
	var first string
	for i := 0; i < 2; i++ {
		r := a.request("POST", events, body, 2, key)
		var res struct{ ID string }
		if r.Code != 201 || json.Unmarshal(r.Body.Bytes(), &res) != nil || res.ID == "" || i == 1 && first != res.ID {
			t.Fatal("replay", r.Code, r.Body)
		}
		first = res.ID
	}
	list := a.list(t, base+"planner?view=cooling&month=2026-12")
	if len(list) != 1 || list[0].GoalID != goal.ID || list[0].Version <= v || string(list[0].Entries) != "[]" {
		t.Fatal(list)
	}
	a.call(t, "POST", events, payload(list[0].Version, 50, 100), 3, 409)
	// 即使删除冷静期来源，也不能撤销已确认的真实预留。
	a.call(t, "DELETE", path, "", list[0].Version, 200)
	var actual, reserved, entries, movements, records int64
	if err := db.QueryRow(`SELECT a.baseline_minor,(SELECT SUM(reserved_minor) FROM reservations WHERE account_id=a.id),
		(SELECT count(*) FROM entries WHERE book_id=a.book_id),(SELECT count(*) FROM movements WHERE book_id=a.book_id),
		(SELECT count(*) FROM goal_events WHERE book_id=a.book_id) FROM accounts a WHERE id=$1`, account).
		Scan(&actual, &reserved, &entries, &movements, &records); err != nil || actual != 300000 || reserved != 299900 || actual-reserved != 100 || entries != 0 || movements != 0 || records != 2 {
		t.Fatalf("actual=%d reserved=%d entries=%d movements=%d records=%d err=%v", actual, reserved, entries, movements, records, err)
	}
}

func TestWishJar(t *testing.T) {
	db, a, b := planningPair(t)
	const wish = pairBase + "planner/date-12345678"
	const list = pairBase + "planner?view=wishes&month=2026-12"
	const proposal = `{"title":"看海","wish":true,"budget_minor":500000}`
	body := func(v int64) string {
		return fmt.Sprintf(`{"name":"看海","mode":"saving","target_minor":500000,"pledge_percent":60,"wish":{"id":"date-12345678","version":%d}}`, v)
	}
	v := a.call(t, "PUT", wish, proposal, 0, 200).Version
	a.call(t, "POST", pairGoals, body(v), -1, 422)
	v = b.call(t, "PUT", wish+"/like", `{"liked":true}`, v, 200).Version
	b.call(t, "POST", pairGoals, body(v-1), -1, 409)
	b.call(t, "POST", pairGoals, strings.Replace(body(v), "500000", "500001", 1), -1, 422)
	a.call(t, "POST", pairGoals, strings.Replace(body(v), `"pledge_percent":60,`, "", 1), -1, 422)
	// 双方同时发起只能产生一份审批，失败的请求连同新目标一起回滚。
	results := make(chan *httptest.ResponseRecorder, 2)
	for _, client := range []plannerClient{a, b} {
		go func() { results <- client.request("POST", pairGoals, body(v), -1, "") }()
	}
	x, y := <-results, <-results
	if x.Code == 409 {
		x, y = y, x
	}
	if x.Code != 202 || y.Code != 409 {
		t.Fatal(x.Code, x.Body, y.Code, y.Body)
	}
	var jar struct {
		ID       string
		Subject  string `json:"subject_id"`
		Reviewer string `json:"reviewer_id"`
	}
	if json.Unmarshal(x.Body.Bytes(), &jar) != nil || jar.Subject == "" {
		t.Fatal(x.Body)
	}
	for _, c := range []plannerClient{a, b} {
		rows := c.list(t, list)
		if len(rows) != 1 || rows[0].GoalID != jar.Subject || rows[0].Version <= v {
			t.Fatal("missing link", rows)
		}
	}
	var count int
	if err := db.QueryRow("SELECT count(*) FROM goals WHERE book_id='pair'").Scan(&count); err != nil || count != 1 {
		t.Fatal("duplicate goals", count, err)
	}
	reviewer := a
	if jar.Reviewer == b.session.User.ID {
		reviewer = b
	}
	reviewer.call(t, "POST", pairApprovals+"/"+jar.ID+"/decide", `{"decision":"reject"}`, 1, 200)
	row := a.list(t, list)[0]
	if row.GoalID != "" {
		t.Fatal("declined wish should be retryable")
	}
	accepted := a.call(t, "POST", pairGoals, body(row.Version), -1, 202)
	b.call(t, "POST", pairApprovals+"/"+accepted.ID+"/decide", `{"decision":"approve"}`, 1, 200)
	row = b.list(t, list)[0]
	got := readPledgeJSON(t, b, pairGoals+"/"+row.GoalID)
	if got["state"] != "active" || got["my_pledge_minor"] != 200000.0 || got["partner_pledge_minor"] != 300000.0 || got["reserved_minor"] != 0.0 {
		t.Fatal(got)
	}
	b.call(t, "POST", pairGoals, body(row.Version), -1, 409)
}
