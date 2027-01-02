package httpapi

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

func TestCatHomeValidation(t *testing.T) {
	for hour := 0; hour < 24; hour++ {
		want := "day"
		if hour < 6 || hour >= 20 {
			want = "night"
		} else if hour < 11 {
			want = "morning"
		}
		if catTimeOfDay(hour) != want {
			t.Fatal("wrong pose", hour)
		}
	}
	style := catStyle{"  小栗子  ", "bell", "peach", "lamp"}
	if style.validate() != nil || style.Name != "小栗子" {
		t.Fatal("trimmed cat name", style)
	}
	for _, bad := range []catStyle{
		{"  ", "none", "mint", "plant"},
		{"小\n栗子", "none", "mint", "plant"},
		{"\u200b", "none", "mint", "plant"},
		{strings.Repeat("猫", 13), "none", "mint", "plant"},
		{"猫", "free", "mint", "plant"},
		{"猫", "none", "brown", "plant"},
		{"猫", "none", "mint", "window"},
	} {
		if bad.validate() == nil {
			t.Fatal("invalid style accepted", bad)
		}
	}
}

func fetchCat(t *testing.T, c plannerClient, base string) catHome {
	t.Helper()
	w := c.request("GET", base+"cat-home", "", -1, "")
	var out catHome
	var fields map[string]any
	if w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") ||
		json.Unmarshal(w.Body.Bytes(), &out) != nil || json.Unmarshal(w.Body.Bytes(), &fields) != nil {
		t.Fatal("cat-home", w.Code, w.Body)
	}
	if len(fields) != 9 {
		t.Fatal("unexpected cat-home response fields", fields)
	}
	return out
}

func TestCatHomePersonal(t *testing.T) {
	db, a, b := planningPair(t)
	book := a.session.DefaultBookID
	base := "/api/v1/books/" + book + "/"
	path := base + "cat-home"
	if h := fetchCat(t, a, base); h.Name != "栗子" || h.FishToday || h.Fish != 0 || h.HasWindow || h.Version != 0 {
		t.Fatal("wrong initial home", h)
	}
	const body = `{"name":"  栗栗  ","collar":"bow","mat":"sky","furniture":"books"}`
	b.call(t, "GET", path, "", -1, 404)
	b.call(t, "PUT", path, body, 0, 404)
	a.call(t, "PUT", path, body, -1, 400)
	for _, extra := range []string{`"fish":50`, `"has_window":true`, `"member_id":"ma"`} {
		a.call(t, "PUT", path, strings.Replace(body, "{", "{"+extra+",", 1), 0, 422)
	}
	key := store.NewID("test")
	saved := a.request("PUT", path, body, 0, key)
	replay := a.request("PUT", path, body, 0, key)
	var result catHome
	if saved.Code != 200 || replay.Code != 200 || json.Unmarshal(replay.Body.Bytes(), &result) != nil || result.Version != 1 {
		t.Fatal("save/replay", saved.Code, replay.Code, replay.Body)
	}
	if h := fetchCat(t, a, base); h.Name != "栗栗" || h.Version != 1 || h.Collar != "bow" || h.Mat != "sky" || h.Furniture != "books" {
		t.Fatal("cat style not persisted", h)
	}
	var seq int
	if err := db.QueryRow("SELECT change_seq FROM books WHERE id=$1", book).Scan(&seq); err != nil || seq != 0 {
		t.Fatal("style changes must not touch the ledger", seq, err)
	}

	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if _, err = tx.Exec(`INSERT INTO entries(id,book_id,kind) VALUES('cancelled',$1,'expense')`, book); err != nil {
		tx.Rollback()
		t.Fatal(err)
	}
	if err = tx.Rollback(); err != nil {
		t.Fatal(err)
	}
	if h := fetchCat(t, a, base); h.Fish != 0 {
		t.Fatal("rolled-back entries must not earn fish", h)
	}

	var account string
	if err := db.QueryRow(`UPDATE accounts SET baseline_minor=5000 WHERE id=(
        SELECT id FROM accounts WHERE book_id=$1 ORDER BY id LIMIT 1) RETURNING id`, book).Scan(&account); err != nil {
		t.Fatal(err)
	}
	for i := 1; i <= 2; i++ {
		row := fmt.Sprintf(`{"kind":"expense","amount_minor":%d,"currency":"CNY","account_id":%q,"occurred_at":"2025-01-0%dT01:00:00+08:00","new_category":{"name":"点心"}}`, i*100, account, i)
		a.call(t, "POST", base+"entries", row, -1, 201)
	}
	if h := fetchCat(t, a, base); h.Fish != 1 || !h.FishToday || h.Version != 1 {
		t.Fatal("backdating should not grant more than one fish", h)
	}
	goal := a.call(t, "POST", base+"goals", `{"name":"私密心愿","mode":"saving","target_minor":500}`, -1, 201)
	event := func(kind string, amount, version int64) {
		data := fmt.Sprintf(`{"type":%q,"amount_minor":%d,"account_id":%q,"occurred_at":"2026-01-01T00:00:00+08:00"}`, kind, amount, account)
		a.call(t, "POST", base+"goals/"+goal.ID+"/events", data, version, 201)
	}
	event("reserve", 450, 1)
	event("release", 200, 2)
	event("reserve", 150, 3)
	if h := fetchCat(t, a, base); h.HasWindow {
		t.Fatal("must use net reservations", h)
	}
	event("reserve", 100, 4)
	event("release", 500, 5)
	if h := fetchCat(t, a, base); !h.HasWindow {
		t.Fatal("window should stay unlocked", h)
	}
	if h := fetchCat(t, b, pairBase); h.HasWindow || h.Fish != 0 || h.Name != "栗子" {
		t.Fatal("personal rewards leaked to shared home", h)
	}
}

func TestCatHomePair(t *testing.T) {
	db, a, b := planningPair(t)
	path := pairBase + "cat-home"
	const body = `{"name":"小橘","collar":"bell","mat":"peach","furniture":"lamp"}`
	a.call(t, "PUT", path, body, 0, 200)
	if h := fetchCat(t, b, pairBase); h.Name != "小橘" || h.Version != 1 {
		t.Fatal("shared style", h)
	}
	writes := make(chan *httptest.ResponseRecorder, 2)
	for i, c := range []plannerClient{a, b} {
		go func() {
			writes <- c.request("PUT", path, strings.Replace(body, "小橘", fmt.Sprintf("布丁%d", i), 1), 1, "")
		}()
	}
	x, y := <-writes, <-writes
	if !(x.Code == 200 && y.Code == 409 || x.Code == 409 && y.Code == 200) {
		t.Fatal("lost concurrent edit", x.Code, y.Code)
	}
	if h := fetchCat(t, b, pairBase); h.Version != 2 || !strings.HasPrefix(h.Name, "布丁") {
		t.Fatal("shared style conflict", h)
	}
	if _, err := db.Exec(`INSERT INTO entries(id,book_id,kind,status) VALUES ('p','pair','expense','pending_review'),('adj','pair','adjustment','posted')`); err != nil {
		t.Fatal(err)
	}
	if h := fetchCat(t, a, pairBase); h.Fish != 0 {
		t.Fatal("pending entry or adjustment earned a fish", h)
	}
	if _, err := db.Exec(`UPDATE entries SET status='posted' WHERE id='p';
        INSERT INTO entries(id,book_id,kind) VALUES ('o','pair','income')`); err != nil {
		t.Fatal(err)
	}
	goal := a.call(t, "POST", pairBase+"goals", `{"name":"周末","mode":"combo","target_minor":500,"cap_minor":500}`, -1, 201)
	target := pairBase + "goals/" + goal.ID + "/events"
	a.call(t, "POST", target, `{"type":"declare","amount_minor":300,"occurred_at":"2026-01-01T12:00:00+08:00"}`, 1, 201)
	if h := fetchCat(t, b, pairBase); !h.FishToday || h.Fish != 1 || h.HasWindow {
		t.Fatal("shared rewards", h)
	}
	b.call(t, "POST", target, `{"type":"declare","amount_minor":200,"occurred_at":"2026-01-02T12:00:00+08:00"}`, 2, 201)
	for _, c := range []plannerClient{a, b} {
		if h := fetchCat(t, c, pairBase); !h.HasWindow {
			t.Fatal("shared window missing", h)
		}
		if h := fetchCat(t, c, "/api/v1/books/"+c.session.DefaultBookID+"/"); h.Name != "栗子" || h.Fish != 0 || h.HasWindow {
			t.Fatal("shared data leaked to personal home", h)
		}
	}
	if _, err := db.Exec(`UPDATE members SET state='left' WHERE id='mb'`); err != nil {
		t.Fatal(err)
	}
	b.call(t, "GET", path, "", -1, 403)
	b.call(t, "PUT", path, body, 2, 403)
}

func TestCatHomeUpgrade(t *testing.T) {
	const migration = "0017_cat_home.sql"
	db := migratedDB(t, migration)
	if _, err := db.Exec(`INSERT INTO users(id,email) VALUES ('a','a@test.example');
        INSERT INTO books(id,kind,name,owner_id) VALUES ('mine','personal','旧账本','a');
        INSERT INTO entries(id,book_id,kind,created_at) VALUES
        ('e1','mine','expense','2025-03-01 15:59:00+00'), ('e2','mine','income','2025-03-01 16:00:00+00'),
        ('e3','mine','expense','2025-03-01 16:01:00+00');
        INSERT INTO goals(id,book_id,name,mode,target_minor) VALUES ('g','mine','旅行','saving',1200);
        INSERT INTO goal_events(id,book_id,goal_id,type,delta_minor) VALUES ('a','mine','g','reserve',1500), ('b','mine','g','release',-300)`); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../migrations/" + migration)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.Exec(string(raw)); err != nil {
		t.Fatal(err)
	}
	var fish, windows int
	if err := db.QueryRow("SELECT (SELECT count(*) FROM cat_fish_days),(SELECT count(*) FROM cat_windows)").Scan(&fish, &windows); err != nil || fish != 2 || windows != 1 {
		t.Fatal("upgrade did not respect ledger days and net reservations", fish, windows, err)
	}
}
