package httpapi

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

func TestYearbookBounds(t *testing.T) {
	sh := time.FixedZone("CST", 8*3600)
	for _, values := range [][]string{nil, {""}, {"0000"}, {"999"}, {"2026 "}, {"-123"}, {"202a"}, {"2024", "2025"}} {
		if _, _, ok := yearbookBounds(values, sh); ok {
			t.Fatalf("unexpected valid year %q", values)
		}
	}
	start, end, ok := yearbookBounds([]string{"2024"}, sh)
	if !ok || start.UTC().Format(time.RFC3339) != "2023-12-31T16:00:00Z" || end.UTC().Format(time.RFC3339) != "2024-12-31T16:00:00Z" || end.Sub(start) != 366*24*time.Hour {
		t.Fatal("wrong local year bounds", start, end)
	}
}

// 严格解码：即使是新加字段，也不能把个人信息或流水明细无意带到共同本。
type yearbookResponse struct {
	Year   int
	Kind   string
	Totals struct {
		Entries, Days int
		Income        string `json:"income_minor"`
		Expense       string `json:"expense_minor"`
		Refund        string `json:"refund_minor"`
		Reimbursement string `json:"reimbursement_minor"`
	}
	Months     []struct{ Month, Entries int }
	Categories []struct {
		Name   string
		Amount string `json:"amount_minor"`
	}
	Events     int    `json:"goal_events"`
	Delta      string `json:"reserved_delta_minor"`
	Reached    int
	Milestones []struct{ Name, Day string }
	Pair       *struct {
		Dates, Wishes int
		MemoryCount   int `json:"memory_count"`
		Memories      []struct{ Day, Memory string }
	}
}

func fetchYearbook(t *testing.T, c plannerClient, base string, year int) yearbookResponse {
	t.Helper()
	w := c.request("GET", fmt.Sprintf("%syearbook?year=%d", base, year), "", -1, "")
	var y yearbookResponse
	dec := json.NewDecoder(strings.NewReader(w.Body.String()))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&y); err != nil || w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") || y.Year != year || y.Months == nil || y.Milestones == nil || y.Categories == nil {
		t.Fatal(w.Code, w.Body, err)
	}
	return y
}

func TestYearbookPersonal(t *testing.T) {
	db, a, b := planningPair(t)
	book := a.session.DefaultBookID
	base := "/api/v1/books/" + book + "/"
	b.call(t, "GET", base+"yearbook?year=2025", "", -1, 404)
	for _, query := range []string{"", "?year=2025&year=2024", "?year=2025-01"} {
		a.call(t, "GET", base+"yearbook"+query, "", -1, 422)
	}
	empty := fetchYearbook(t, a, base, 2025)
	if empty.Totals.Entries != 0 || empty.Events != 0 || empty.Pair != nil || empty.Delta != "0" || empty.Kind != "personal" {
		t.Fatal("unexpected data on blank ledger", empty)
	}
	run := func(q string) {
		t.Helper()
		if _, err := db.Exec(q, book); err != nil {
			t.Fatal(err)
		}
	}
	run(`UPDATE books SET timezone='Asia/Shanghai' WHERE id=$1`)
	run(`INSERT INTO entries (id,book_id,kind,current_version,status) VALUES
      ('old',$1,'expense',1,'posted'),('edit',$1,'expense',2,'posted'),('return',$1,'refund',1,'posted'),
      ('reimb',$1,'reimbursement',1,'posted'),('in',$1,'income',1,'posted'),('between',$1,'transfer',1,'posted'),
      ('gone',$1,'expense',1,'voided'),('waiting',$1,'income',1,'pending_review')`)
	run(`UPDATE entries SET origin_id='old' WHERE id='return' AND book_id=$1`)
	run(`INSERT INTO entry_revisions (id,book_id,entry_id,revision,amount_minor,occurred_at) VALUES
      ('r1',$1,'old',1,15000,'2024-12-31 15:59:59+00'),('r2',$1,'edit',1,99999,'2025-02-01 12:00+08'),
      ('r3',$1,'edit',2,7000,'2025-01-01 00:00+08'),('r4',$1,'return',1,2000,'2024-12-31 16:00+00'),
      ('r5',$1,'reimb',1,1500,'2025-12-31 15:59:59+00'),('r6',$1,'in',1,34000,'2025-12-31 16:00+00'),
      ('r7',$1,'between',1,4000,'2025-02-01 12:00+08'),('r8',$1,'gone',1,99000,'2025-02-01 12:00+08'),
      ('r9',$1,'waiting',1,77000,'2025-02-01 12:00+08')`)
	run(`INSERT INTO goals (id,book_id,name,mode,target_minor,state) VALUES
      ('a',$1,'小房子','saving',5000,'archived'),('b',$1,'去新疆','combo',3000,'active'),
      ('c',$1,'没有事件','saving',300,'reached')`)
	run(`INSERT INTO goal_events (id,book_id,goal_id,type,delta_minor,created_at) VALUES
      ('e1',$1,'a','reserve',2000,'2024-12-21 09:00+08'),('e2',$1,'a','reserve',3000,'2024-12-31 16:01+00'),
      ('e3',$1,'a','move',1000,'2025-01-04 09:00+08'),('e4',$1,'a','release',-4000,'2025-01-05 09:00+08'),
      ('e5',$1,'b','reserve',3000,'2024-10-03 09:00+08'),('e6',$1,'b','release',500,'2025-01-01 10:00+08'),
      ('e7',$1,'b','reserve',1000,'2025-01-04 09:00+08')`)
	y := fetchYearbook(t, a, base, 2025)
	if y.Totals.Entries != 3 || y.Totals.Days != 2 || y.Totals.Expense != "7000" || y.Totals.Refund != "2000" || y.Totals.Reimbursement != "1500" || y.Totals.Income != "0" ||
		len(y.Months) != 2 || y.Months[0].Month != 1 || y.Months[0].Entries != 2 || y.Months[1].Month != 12 ||
		len(y.Categories) != 1 || y.Categories[0].Amount != "7000" {
		t.Fatal("bad cash flow or month", y)
	}
	if y.Events != 5 || y.Delta != "-1500" || y.Reached != 1 || len(y.Milestones) != 1 || y.Milestones[0].Day != "2025-01-01" || y.Milestones[0].Name != "小房子" {
		t.Fatal("must count first crossing only, including history before archival", y)
	}
	if last := fetchYearbook(t, a, base, 2024); last.Totals.Expense != "15000" || last.Totals.Refund != "0" || last.Reached != 1 {
		t.Fatal("refund reassigned to previous year", last)
	}
	if next := fetchYearbook(t, a, base, 2026); next.Totals.Income != "34000" || next.Totals.Entries != 1 {
		t.Fatal("wrong year boundary", next)
	}
	if pair := fetchYearbook(t, b, pairBase, 2025); pair.Totals.Entries != 0 || pair.Events != 0 || len(pair.Milestones) != 0 || pair.Pair == nil {
		t.Fatal("personal data leaked", pair)
	}
}

func TestYearbookPair(t *testing.T) {
	db, a, b := planningPair(t)
	const route = pairBase + "yearbook?year=2025"
	outsider := newPlannerClient(t, a.h, "outside")
	outsider.call(t, "GET", route, "", -1, 404)
	plannerClient{h: a.h}.call(t, "GET", route, "", -1, 401)
	const plan = pairBase + "planner/date-12345678"
	v := a.call(t, "PUT", plan, `{"title":"轮渡","wish":true}`, 0, 200).Version
	v = b.call(t, "PUT", plan+"/like", `{"liked":true}`, v, 200).Version
	v = b.call(t, "PUT", plan, `{"title":"轮渡","wish":true,"day":"2025-02-01","done":true,"memory":"  看见海鸥  "}`, v, 200).Version
	a.call(t, "PUT", pairBase+"planner/date-12345679", `{"title":"不计","day":"2025-02-02","note":"备注","memory":"未完成"}`, 0, 200)
	a.call(t, "PUT", pairBase+"planner/date-12345680", `{"title":"不计","day":"2024-02-02","done":true,"memory":"去年的回忆"}`, 0, 200)
	for i := 0; i < 3; i++ {
		charge := fmt.Sprintf(`{"kind":"expense","amount_minor":8000,"occurred_at":"2025-01-29T12:00:00+08:00","new_category":{"name":"用餐"},"planner":{"id":"date-12345678","version":%d},"splits":[{"member_id":"ma","paid_minor":8000,"share_minor":4000},{"member_id":"mb","share_minor":4000}]}`, v)
		a.call(t, "POST", pairBase+"entries", charge, -1, 201)
	}
	for _, client := range []plannerClient{a, b} {
		y := fetchYearbook(t, client, pairBase, 2025)
		if y.Kind != "pair" || y.Pair == nil || y.Pair.Dates != 1 || y.Pair.Wishes != 1 || y.Pair.MemoryCount != 1 || len(y.Pair.Memories) != 1 || y.Pair.Memories[0].Memory != "看见海鸥" || y.Pair.Memories[0].Day != "2025-02-01" || y.Totals.Entries != 3 || y.Totals.Expense != "24000" || len(y.Months) != 1 || y.Months[0].Month != 1 {
			t.Fatal("wrong shared yearbook", y)
		}
	}
	if _, err := db.Exec(`UPDATE members SET state='left' WHERE id='mb'`); err != nil {
		t.Fatal(err)
	}
	b.call(t, "GET", route, "", -1, 403)
	if _, err := db.Exec(`UPDATE books SET state='frozen' WHERE id='pair'`); err != nil {
		t.Fatal(err)
	}
	a.call(t, "GET", route, "", -1, 403)
}
