package httpapi

import (
	"encoding/json"
	"net/url"
	"slices"
	"testing"
	"time"
)

// 真实 PostgreSQL、登录和 HTTP 处理器，不用模拟接口。记录暖缓存耗时而不设置依赖硬件的 CI 时限。
// 性能门槛用可重复的约束表示：按页响应、全年合计正确、回访限制、响应体有限。
func TestRoadmapLargeLedger(t *testing.T) {
	db, user, _ := planningPair(t)
	book := user.session.DefaultBookID
	for _, stmt := range []string{
		`INSERT INTO entries(book_id,id,kind) SELECT $1,'large-'||i,'expense' FROM generate_series(1,24000) i`,
		`INSERT INTO entry_revisions(book_id,id,entry_id,revision,amount_minor,occurred_at,merchant,account_id,category_id)
		SELECT $1,'large-r-'||i,'large-'||i,1,i,
		'2024-01-01 00:00:00+08'::timestamptz+i*interval '20 minutes',
		CASE i WHEN 1 THEN '第一笔车票' ELSE '出行' END,
		(SELECT id FROM accounts WHERE book_id=$1 LIMIT 1),
		(SELECT id FROM categories WHERE book_id=$1 AND kind='expense' LIMIT 1)
		FROM generate_series(1,24000) i`,
		`INSERT INTO movements(id,book_id,revision_id,account_id,delta_minor,effective_at)
		SELECT 'move-'||id,book_id,id,account_id,-amount_minor,occurred_at FROM entry_revisions WHERE book_id=$1`,
		`INSERT INTO purchase_reviews(book_id,entry_id,entry_version,rating) SELECT $1,'large-'||i,1,'worth' FROM generate_series(1,1000) i`,
	} {
		if _, err := db.Exec(stmt, book); err != nil {
			t.Fatal(err)
		}
	}
	for _, table := range []string{"entries", "entry_revisions", "movements", "purchase_reviews"} {
		if _, err := db.Exec("ANALYZE " + table); err != nil {
			t.Fatal(err)
		}
	}
	path := "/api/v1/books/" + book + "/"
	rangeQuery := "entries?from=2024-01-01&to=2025-01-01&limit=50"
	for _, tc := range []struct{ name, suffix string }{
		{"entries", rangeQuery},
		{"keyword", rangeQuery + "&q=" + url.QueryEscape("第一笔车票")},
		{"amount", rangeQuery + "&sort=amount_desc"},
		{"yearbook", "yearbook?year=2024"},
		{"reviews", "purchase-reviews"},
		{"cat", "cat-home"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var durations []time.Duration
			var payload []byte
			for i := 0; i <= 20; i++ {
				start := time.Now()
				r := user.request("GET", path+tc.suffix, "", -1, "")
				elapsed := time.Since(start)
				if r.Code != 200 || r.Body.Len() > 96*1024 {
					t.Fatal(r.Code, r.Body.Len())
				}
				payload = r.Body.Bytes()
				if i > 0 {
					durations = append(durations, elapsed)
				}
			}
			slices.Sort(durations)
			t.Logf("ledger=24000 endpoint=%s n=%d median=%s p95=%s bytes=%d", tc.name, len(durations), durations[9], durations[18], len(payload))
			var result struct {
				Items  []EntryView
				Totals struct {
					Entries int
					Expense string `json:"expense_minor"`
				}
				Pending, History []json.RawMessage
				Categories       []struct{ Worth int }
				Fish             int
			}
			if err := json.Unmarshal(payload, &result); err != nil {
				t.Fatal(err)
			}
			switch tc.name {
			case "entries", "amount":
				if len(result.Items) != 50 || result.Items[0].ID != "large-24000" {
					t.Fatal("page results")
				}
			case "keyword":
				if len(result.Items) != 1 || result.Items[0].ID != "large-1" {
					t.Fatal("history query")
				}
			case "yearbook":
				if result.Totals.Entries != 24000 || result.Totals.Expense != "288012000" {
					t.Fatal(result.Totals)
				}
			case "reviews":
				if len(result.Pending) != 10 || len(result.History) != 20 || len(result.Categories) != 1 || result.Categories[0].Worth != 1000 {
					t.Fatal("review limits or category count")
				}
			case "cat":
				if result.Fish != 1 {
					t.Fatal("batch should earn one fish")
				}
			}
		})
	}
}
