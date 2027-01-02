package httpapi

import (
	"encoding/json"
	"net/url"
	"reflect"
	"strings"
	"testing"
)

func TestSearchFilterBinding(t *testing.T) {
	one := joinFilter([]string{"q=a&tag=b"})
	two := joinFilter([]string{"q=a", "tag=b"})
	if one == two || one == joinFilter([]string{"q=a%26tag=b"}) || two != joinFilter([]string{"tag=b", "q=a"}) {
		t.Fatal("a literal ampersand must not turn into another filter")
	}
	if joinFilter([]string{"to=2026-04-01", "from=2026-01-01"}) != "from=2026-01-01&to=2026-04-01" {
		t.Fatal("regular date filters must keep existing cursor bindings")
	}
}

func TestSearchEntries(t *testing.T) {
	db, alice, bob := planningPair(t)
	book := alice.session.DefaultBookID
	private := "/api/v1/books/" + book + "/entries?"
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := db.Exec(sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO categories(id,book_id,kind,name,normalized_name)
		VALUES ('c',$1,'expense','跨月餐费','跨月餐费')`, book)
	exec(`INSERT INTO entries(id,book_id,kind,source,origin_id) VALUES
		('old',$1,'expense','web',NULL),('back',$1,'refund','import','old'),
		('same1',$1,'expense','web',NULL),('same2',$1,'expense','web',NULL),
		('before',$1,'expense','web',NULL),('after',$1,'expense','web',NULL),
		('partner','pair','expense','web',NULL)`, book)
	exec(`INSERT INTO entry_revisions(id,book_id,entry_id,revision,amount_minor,occurred_at,category_id,merchant,note) VALUES
		('old_r',$1,'old',1,3000,'2026-11-01T00:00:00+08','c','Cafe 50%_店',''),
		('back_r',$1,'back',1,250,'2026-12-01T00:00:01+08','c','','部分退还'),
		('s1_r',$1,'same1',1,3000,'2026-12-02T00:00:00.123456+08','c','同日',''),
		('s2_r',$1,'same2',1,3000,'2026-12-02T00:00:00.123456+08','c','同日',''),
		('before_r',$1,'before',1,50,'2026-10-31T23:59:59.999999+08','c','区间外',''),
		('after_r',$1,'after',1,50,'2027-01-01T00:00:00+08','c','区间外',''),
		('partner_r','pair','partner',1,3000,'2026-11-01T00:00:00+08',NULL,'Cafe 50%_店','')`, book)
	exec(`INSERT INTO entry_tags(book_id,entry_id,tag) VALUES ($1,'old','晚餐约会')`, book)
	type page struct {
		Items []EntryView `json:"items"`
		Next  string      `json:"next_cursor"`
	}
	get := func(path string) page {
		t.Helper()
		w := alice.request("GET", path, "", -1, "")
		var p page
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &p) != nil {
			t.Fatalf("%s: %d %s", path, w.Code, w.Body)
		}
		return p
	}
	check := func(path string, want ...string) string {
		t.Helper()
		p := get(path)
		var ids []string
		for _, item := range p.Items {
			ids = append(ids, item.ID)
		}
		if !reflect.DeepEqual(ids, want) {
			t.Fatalf("%s: got %v, want %v", path, ids, want)
		}
		return p.Next
	}
	dates := "from=2026-11-01&to=2027-01-01"
	base := private + dates
	check(base, "same2", "same1", "back", "old")
	check(base+"&q="+url.QueryEscape("cAfE 50%_"), "back", "old")
	check(base+"&q=%25", "back", "old")
	check(base+"&q=_", "back", "old")
	check(base+"&q=old", "back", "old")
	check(base+"&q="+url.QueryEscape("餐约"), "old")
	check(base+"&q="+url.QueryEscape("退还"), "back")
	check(base+"&q="+url.QueryEscape("跨月")+"&kind=refund&source=import&min_minor=250&max_minor=250", "back")
	check(base+"&category_name="+url.QueryEscape("跨月餐费")+"&min_minor=3000", "same2", "same1", "old")
	check(private+"from=2026-12-01&to=2026-12-02&q=cafe", "back")
	check(pairBase+"entries?"+dates+"&q=cafe", "partner")

	sorted := base + "&sort=amount_desc&limit=1"
	cursor := check(sorted, "same2")
	if cursor == "" {
		t.Fatal("missing next cursor")
	}
	for _, path := range []string{
		base + "&cursor=" + url.QueryEscape(cursor),
		sorted + "&kind=refund&cursor=" + url.QueryEscape(cursor),
		pairBase + "entries?" + dates + "&sort=amount_desc&limit=1&cursor=" + url.QueryEscape(cursor),
	} {
		w := alice.request("GET", path, "", -1, "")
		if w.Code != 409 || !strings.Contains(w.Body.String(), "CURSOR_EXPIRED") {
			t.Fatalf("cursor not bound to book or filters: %s (%d %s)", path, w.Code, w.Body)
		}
	}
	for _, next := range []string{"same1", "old", "back"} {
		cursor = check(sorted+"&cursor="+url.QueryEscape(cursor), next)
	}
	if cursor != "" {
		t.Fatal("unexpected extra page")
	}
	for _, invalid := range []string{"sort=bad", "min_minor=hi", "min_minor=300&max_minor=0", "max_minor=-1", "from=2026-01-02&to=2026-01-02", "q=" + strings.Repeat("z", 129)} {
		if w := alice.request("GET", private+invalid, "", -1, ""); w.Code < 400 || w.Code >= 500 {
			t.Errorf("invalid query %s: %d", invalid, w.Code)
		}
	}
	if w := bob.request("GET", base+"&q=cafe", "", -1, ""); w.Code != 403 && w.Code != 404 {
		t.Fatalf("partner could read private search: %d", w.Code)
	}

	// 大账本上只请求前两页，并能直接按关键字命中最后一笔，不依赖客户端全量加载。
	exec(`INSERT INTO entries(id,book_id,kind)
	    SELECT 'hist_'||i,$1,'expense' FROM generate_series(1,10001) i`, book)
	exec(`INSERT INTO entry_revisions(id,book_id,entry_id,revision,amount_minor,occurred_at,merchant)
	    SELECT 'hist_r_'||i,$1,'hist_'||i,1,i,'2024-01-01T00:00:00+08'::timestamptz+i*interval '10 minutes',
	    CASE WHEN i=1 THEN '最早一笔' ELSE '历史消费' END FROM generate_series(1,10001) i`, book)
	large := private + "from=2024-01-01&to=2024-04-01&sort=amount_desc&limit=50"
	first := get(large)
	if len(first.Items) != 50 || first.Next == "" || first.Items[0].ID != "hist_10001" || first.Items[49].ID != "hist_9952" {
		t.Fatal("large search did not return the first 50 rows")
	}
	second := get(large + "&cursor=" + url.QueryEscape(first.Next))
	if len(second.Items) != 50 || second.Next == "" || second.Items[0].ID != "hist_9951" {
		t.Fatal("large search did not resume at the correct boundary")
	}
	check(large+"&q="+url.QueryEscape("最早一笔"), "hist_1")
}
