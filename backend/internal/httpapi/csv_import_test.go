package httpapi

import (
	"encoding/json"
	"fmt"
	"testing"

	"github.com/2892862085/SwiftTally-app/backend/internal/service"
)

func TestCSVImport(t *testing.T) {
	db := registrationDB(t)
	c := newPlannerClient(t, NewServer(service.NewLedger(db), service.NewAuth(db), db, false).Handler(true), "csv")
	book := c.session.DefaultBookID
	base := "/api/v1/books/" + book + "/imports/"
	type batch struct {
		ID      string `json:"id"`
		State   string `json:"state"`
		Version int64  `json:"version"`
		Expense int64  `json:"expense_minor"`
		Rows    []struct {
			State   string `json:"state"`
			Message string `json:"message"`
			ID      string `json:"entry_id"`
		} `json:"rows"`
	}
	post := func(path, body string, version int64) batch {
		t.Helper()
		w := c.request("POST", base+path, body, version, "")
		var b batch
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &b) != nil || len(b.Rows) == 0 {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return b
	}
	const expense = `{"row_no":2,"kind":"expense","external_id":"E","category_name":"餐饮","merchant":"晚餐","account_name":"日常钱包","occurred_at":"2025-11-30T19:00:00+08:00","amount_minor":10000}`
	const refund = `{"row_no":1,"kind":"refund","external_id":"R","original_external_id":"E","account_name":"日常钱包","occurred_at":"2025-12-01T20:00:00+08:00","amount_minor":3000}`
	const preview = `{"source":"csv","rows":[` + refund + `,` + expense + `,{"row_no":3,"kind":"repayment","account_name":"日常钱包","occurred_at":"2025-11-30T19:00:00+08:00","amount_minor":10000}]}`
	// 退款在文件中排在原单之前、跨月，且混入一笔缺失期次的还款。
	b := post("preview", preview, -1)
	if b.Expense != 7000 || b.Rows[0].State != "ready" || b.Rows[1].State != "ready" || b.Rows[2].State != "review" {
		t.Fatalf("unexpected preview: %+v", b)
	}
	const actions = `{"rows":[{"row_no":1,"action":"keep"},{"row_no":2,"action":"keep"},{"row_no":3,"action":"skip"}]}`
	stale := post("preview", preview, -1)
	got := post(b.ID+"/commit", actions, b.Version)
	if got.State != "committed" || got.Expense != 7000 || got.Rows[0].State != "posted" || got.Rows[1].State != "posted" {
		t.Fatalf("unexpected result: %+v", got)
	}
	var origin, kind, source string
	if err := db.QueryRow("SELECT origin_id,kind,source FROM entries WHERE id=$1", got.Rows[0].ID).Scan(&origin, &kind, &source); err != nil || origin != got.Rows[1].ID || kind != "refund" || source != "import" {
		t.Fatal("incorrect refund", err, origin, kind, source)
	}
	check := func(want int, delta int64) {
		t.Helper()
		var n int
		var amount int64
		if err := db.QueryRow(`SELECT count(*),COALESCE(SUM(m.delta_minor),0)
            FROM entries e JOIN entry_revisions r ON r.entry_id=e.id JOIN movements m ON m.revision_id=r.id
            WHERE e.book_id=$1 AND e.status='posted'`, book).Scan(&n, &amount); err != nil || n != want || amount != delta {
			t.Fatal("unexpected movements", err, n, amount)
		}
		var balance, expense int64
		if err := db.QueryRow(`SELECT
			(SELECT COALESCE(sum(delta_minor),0) FROM account_totals WHERE book_id=$1),
			(SELECT COALESCE(sum(net_minor),0) FROM daily_expenses WHERE book_id=$1)`, book).Scan(&balance, &expense); err != nil || balance != delta || expense != -delta {
			t.Fatal("unexpected account or expense rollup", err, balance, expense)
		}
	}
	check(2, -7000)
	dup := post("preview", preview, -1)
	if dup.Rows[0].State != "duplicate" || dup.Rows[1].State != "duplicate" || dup.Expense != 0 {
		t.Fatalf("duplicate: %+v", dup)
	}
	post(stale.ID+"/commit", actions, stale.Version)
	check(2, -7000)
	// 归并只是建立来源映射，撤回时不能作废已有的原单和退款。
	merge := post("preview", `{"source":"other","rows":[`+expense+`]}`, -1)
	link := post(merge.ID+"/commit", fmt.Sprintf(`{"rows":[{"row_no":2,"action":"merge","existing_entry_id":"%s"}]}`, origin), merge.Version)
	if link.State != "committed" || link.Expense != 0 || link.Rows[0].ID != origin {
		t.Fatal("merge must not create a second expense", link)
	}
	post(link.ID+"/rollback", "{}", link.Version)
	check(2, -7000)
	// 旧批次原单及本账本导出 ID 均可关联。超额退款失败，不丢失成功行，不把失败行计入净额。
	m := post("preview", fmt.Sprintf(`{"source":"csv","rows":[
        {"row_no":1,"kind":"refund","external_id":"R2","original_external_id":"E","account_name":"日常钱包","occurred_at":"2025-12-02T00:00:00+08:00","amount_minor":1000},
        {"row_no":2,"kind":"refund","external_id":"R3","original_external_id":"%s","account_name":"日常钱包","occurred_at":"2025-12-02T01:00:00+08:00","amount_minor":7000},
        {"row_no":3,"kind":"refund","external_id":"R4","original_external_id":"unknown","account_name":"日常钱包","occurred_at":"2025-12-03T00:00:00+08:00","amount_minor":1000}]}`, origin), -1)
	if m.Rows[2].State != "review" {
		t.Fatal("unknown original", m)
	}
	mixed := post(m.ID+"/commit", actions, m.Version)
	if mixed.State != "partial" || mixed.Expense != -1000 || mixed.Rows[1].State != "invalid" || mixed.Rows[1].Message == "" {
		t.Fatalf("partial: %+v", mixed)
	}
	check(3, -6000)
	// 另一个批次的有效退款必须阻止撤回原单，但同批退款仍可撤回。
	blocked := post(got.ID+"/rollback", "{}", got.Version)
	if blocked.State != "partial" || blocked.Rows[0].State != "rolled_back" || blocked.Rows[1].State != "blocked" {
		t.Fatal("external refund must block original", blocked)
	}
	check(2, -9000)
	if again := post("preview", preview, -1); again.Rows[1].State != "duplicate" {
		t.Fatal("blocked original must not be imported twice", again)
	}
	post(m.ID+"/rollback", "{}", mixed.Version)
	check(1, -10000)
	out := post(got.ID+"/rollback", "{}", blocked.Version)
	if out.State != "rolled_back" {
		t.Fatal("rollback", out)
	}
	check(0, 0)
	// 倒序文件正常导入并整批撤回，事件号可重新使用。
	retry := post("preview", preview, -1)
	result := post(retry.ID+"/commit", actions, retry.Version)
	check(2, -7000)
	post(retry.ID+"/rollback", "{}", result.Version)
	check(0, 0)

	// 混合账户同号时，退款按本行归属匹配，不能扣错另一个账户的可退金额。
	multi := post("preview", `{"source":"csv","rows":[`+expense+`,
		{"row_no":3,"kind":"expense","external_id":"E","account_name":"支付宝","category_name":"餐饮","merchant":"午餐","occurred_at":"2025-11-30T12:00:00+08:00","amount_minor":500},
		{"row_no":1,"kind":"refund","external_id":"RP","original_external_id":"E","account_name":"支付宝","occurred_at":"2025-12-01T20:00:00+08:00","amount_minor":100}]}`, -1)
	multi = post(multi.ID+"/commit", `{"rows":[{"row_no":1,"action":"keep"},{"row_no":2,"action":"keep"},{"row_no":3,"action":"keep"}]}`, multi.Version)
	if err := db.QueryRow("SELECT origin_id FROM entries WHERE id=$1", multi.Rows[0].ID).Scan(&origin); err != nil || origin == "" || origin != multi.Rows[2].ID {
		t.Errorf("wrong source account: %v %s %+v", err, origin, multi)
	}
	post(multi.ID+"/rollback", "{}", multi.Version)
	check(0, 0)

	// 模拟旧客户端的合并行：既无 merged 标记，又没有为该行单独创建流水的请求回执。
	only := post("preview", `{"source":"csv","rows":[`+expense+`]}`, -1)
	only = post(only.ID+"/commit", `{"rows":[{"row_no":2,"action":"keep"}]}`, only.Version)
	legacy := post("preview", `{"source":"other","rows":[`+expense+`]}`, -1)
	legacy = post(legacy.ID+"/commit", fmt.Sprintf(`{"rows":[{"row_no":2,"action":"merge","existing_entry_id":"%s"}]}`, only.Rows[0].ID), legacy.Version)
	if _, err := db.Exec("UPDATE import_rows SET payload=payload-'merged' WHERE batch_id IN ($1,$2)", legacy.ID, only.ID); err != nil {
		t.Fatal(err)
	}
	if out := post(legacy.ID+"/rollback", "{}", legacy.Version); out.Rows[0].State != "blocked" {
		t.Fatal("legacy merge must preserve original", out)
	}
	check(1, -10000)
	// 旧版实际入账的行保有按批次、行号和流水号记录的请求回执，仍可安全撤回。
	if _, err := db.Exec(`INSERT INTO requests (id, actor_id, book_id, request_key, method, path, query, payload_hash, status, status_code, result_ref)
		SELECT 'legacy',owner_id,book_id,'legacy-row2','POST',$2,'#row2','test','succeeded',201,$3 FROM import_batches WHERE id=$1`,
		only.ID, base+only.ID+"/commit", only.Rows[0].ID); err != nil {
		t.Fatal(err)
	}
	post(only.ID+"/rollback", "{}", only.Version)
	check(0, 0)
}
