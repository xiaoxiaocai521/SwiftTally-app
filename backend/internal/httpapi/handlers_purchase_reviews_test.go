package httpapi

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

func TestPurchaseCutoff(t *testing.T) {
	loc := time.FixedZone("Shanghai", 8*3600)
	now := time.Date(2024, 3, 6, 16, 0, 1, 0, time.UTC)
	if got := purchaseCutoff(now, loc); !got.Equal(time.Date(2024, 2, 29, 16, 0, 0, 0, time.UTC)) {
		t.Fatal(got)
	}
}

func TestPurchaseReviews(t *testing.T) {
	db, a, b := planningPair(t)
	book := a.session.DefaultBookID
	path := "/api/v1/books/" + book + "/purchase-reviews"
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := db.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO categories(id,book_id,kind,name,normalized_name) VALUES('rev-cat',$1,'expense','旅行纪念','旅行纪念')`, book)
	exec(`INSERT INTO entries(id,book_id,kind,origin_id,status) VALUES
		('due',$1,'expense',NULL,'posted'),('skip',$1,'expense',NULL,'posted'),
		('early',$1,'expense',NULL,'posted'),('void',$1,'expense',NULL,'voided'),
		('inc',$1,'income',NULL,'posted'),('ref',$1,'refund','due','posted'),
		('back',$1,'reimbursement','due','posted'),('old',$1,'expense',NULL,'posted'),
		('full',$1,'refund','old','posted')`, book)
	exec(`INSERT INTO entry_revisions(id,book_id,entry_id,revision,amount_minor,occurred_at,merchant,category_id,note)
		SELECT 'r-'||id,book_id,id,1,CASE id WHEN 'ref' THEN 100 WHEN 'back' THEN 150 ELSE 1000 END,
		CASE id WHEN 'early' THEN now() ELSE now()-interval '10 days' END,
		'春日咖啡','rev-cat','仅私人备注' FROM entries WHERE book_id=$1`, book)
	type item struct {
		ID, Rating string
		Version    int
		Net        int `json:"net_minor"`
	}
	type result struct {
		Pending, History []item
		Categories       []struct {
			Category               string
			Worth, Neutral, Regret int
		}
	}
	list := func() result {
		t.Helper()
		r := a.request("GET", path, "", -1, "")
		var out result
		if r.Code != 200 || !strings.Contains(r.Header().Get("Cache-Control"), "no-store") || json.Unmarshal(r.Body.Bytes(), &out) != nil || strings.Contains(r.Body.String(), "仅私人备注") {
			t.Fatal("reviews", r.Code, r.Body)
		}
		return out
	}
	out := list()
	if len(out.Pending) != 2 || len(out.Categories) != 0 || len(out.History) != 0 {
		t.Fatal("eligibility", out)
	}
	for _, row := range out.Pending {
		if row.ID != "due" && row.ID != "skip" || row.ID == "due" && row.Net != 750 {
			t.Fatal(row)
		}
	}
	const body = `{"entry_version":1,"net_minor":750,"rating":"worth"}`
	b.call(t, "GET", path, "", -1, 404)
	b.call(t, "PUT", path+"/due", body, 0, 404)
	a.call(t, "GET", pairBase+"purchase-reviews", "", -1, 404)
	a.call(t, "PUT", pairBase+"purchase-reviews/due", body, 0, 404)
	for _, id := range []string{"early", "full", "old", "void", "inc", "ref", "missing"} {
		a.call(t, "PUT", path+"/"+id, body, 0, 404)
	}
	a.call(t, "PUT", path+"/due", body, -1, 400)
	a.call(t, "PUT", path+"/due", strings.Replace(body, "worth", "default", 1), 0, 422)
	a.call(t, "PUT", path+"/due", strings.Replace(body, "750", "1000", 1), 0, 409)
	a.call(t, "PUT", path+"/due", strings.Replace(body, ":1,", ":2,", 1), 0, 409)
	check := func() string {
		var value string
		err := db.QueryRow(`SELECT concat(change_seq,':',(SELECT count(*) FROM entries WHERE book_id=$1),
			':',(SELECT count(*) FROM movements WHERE book_id=$1)) FROM books WHERE id=$1`, book).Scan(&value)
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	before := check()
	key := store.NewID("test")
	for i := 0; i < 2; i++ {
		r := a.request("PUT", path+"/due", body, 0, key)
		var got struct{ Version int }
		if r.Code != 200 || json.Unmarshal(r.Body.Bytes(), &got) != nil || got.Version != 1 {
			t.Fatal(r.Code, r.Body)
		}
	}
	a.call(t, "PUT", path+"/due", body, 0, 409)
	a.call(t, "PUT", path+"/skip", `{"entry_version":1,"net_minor":1000,"rating":"skip"}`, 0, 200)
	out = list()
	if len(out.Pending) != 0 || len(out.History) != 2 || len(out.Categories) != 1 || out.Categories[0].Worth != 1 || out.Categories[0].Category != "旅行纪念" {
		t.Fatal(out)
	}
	for i, rating := range []string{"neutral", "regret"} {
		a.call(t, "PUT", path+"/due", strings.Replace(body, "worth", rating, 1), int64(i+1), 200)
	}
	out = list()
	if out.Categories[0].Regret != 1 || out.Categories[0].Worth != 0 || out.Categories[0].Neutral != 0 || before != check() {
		t.Fatal("changed ledger or duplicate review", out)
	}
	exec(`UPDATE entry_revisions SET amount_minor=850 WHERE entry_id='ref' AND book_id=$1`, book)
	if got := list(); len(got.Categories) != 0 || len(got.History) != 1 {
		t.Fatal("fully returned", got)
	}
	exec(`INSERT INTO entry_revisions(id,book_id,entry_id,revision,amount_minor,occurred_at)
		VALUES('r-next',$1,'skip',2,500,now()-interval '9 days')`, book)
	exec(`UPDATE entries SET current_version=2 WHERE book_id=$1 AND id='skip'`, book)
	if got := list(); len(got.Pending) != 1 || got.Pending[0].ID != "skip" || len(got.History) != 0 {
		t.Fatal("changed purchase reused old review", fmt.Sprint(got))
	}
}
