package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/jpeg"
	"net/url"
	"strings"
	"testing"

	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

const tripData = `{"title":" 海边两日 ","start_day":"2025-01-30","end_day":"2025-01-31","budget_minor":12000,"itinerary":[{"day":"2025-01-31","title":"回家"},{"day":"2025-01-30","title":" 看海 "},{"day":"2025-01-30","title":"逛夜市"}]}`
const tripLink = `{"entry_version":1}`

func TestTripPlanValidation(t *testing.T) {
	p, issue := decodeTripPlan([]byte(tripData))
	if issue != nil || p.Title != "海边两日" || p.Itinerary[0].Title != "看海" || p.Itinerary[1].Title != "逛夜市" {
		t.Fatalf("%+v %v", p, issue)
	}
	for _, bad := range []string{
		strings.Replace(tripData, "2025-01-30", "2025-01-32", 1),
		strings.Replace(tripData, "2025-01-31", "2025-01-29", 1),
		strings.Replace(tripData, "2025-01-30", "2025-01-31", 1),
		strings.Replace(tripData, "海边两日", `\u0000`, 1),
		strings.Replace(tripData, "海边两日", strings.Repeat("山", 49), 1),
		strings.Replace(tripData, "逛夜市", " ", 1),
		strings.Replace(tripData, "12000", "-1", 1),
		strings.Replace(tripData, "12000", "1000000000000", 1),
		strings.Replace(tripData, "12000", "null", 1),
		strings.Replace(tripData, "12000", "1.01", 1),
		strings.Replace(tripData, "12000", `12000,"book_id":"another"`, 1),
		strings.Replace(tripData, `"回家"`, `"回家","attachment_id":"file"`, 1),
		tripData + `{}`,
	} {
		if _, issue := decodeTripPlan([]byte(bad)); issue == nil {
			t.Fatal("invalid trip accepted", bad)
		}
	}
}

func tripTestJPEG(t *testing.T, width int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, image.NewRGBA(image.Rect(0, 0, width, 8)), nil); err != nil {
		t.Fatal(err)
	}
	exif := []byte("Exif\x00\x00private-location")
	raw := append([]byte{0xff, 0xd8, 0xff, 0xe1, 0, byte(len(exif) + 2)}, exif...)
	return append(raw, buf.Bytes()[2:]...)
}

func tripTestPhoto(raw []byte) string {
	return fmt.Sprintf(`{"jpeg_base64":%q}`, base64.StdEncoding.EncodeToString(raw))
}

func TestTripPhotoValidation(t *testing.T) {
	raw := tripTestJPEG(t, 768)
	jpegData, issue := tripThumbnail([]byte(tripTestPhoto(raw)))
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(jpegData))
	if issue != nil || err != nil || cfg.Width != 768 || cfg.Height != 8 || bytes.Contains(jpegData, []byte("private-location")) {
		t.Fatal("thumbnail not sanitized", err, issue)
	}
	for _, bad := range []string{
		tripTestPhoto([]byte("<svg/>")), tripTestPhoto(raw[:len(raw)/2]), tripTestPhoto(tripTestJPEG(t, 769)),
		tripTestPhoto(append(raw, make([]byte, 256<<10)...)), `{"jpeg_base64":"not base64"}`,
		`{"attachment_id":"personal"}`,
	} {
		if _, issue := tripThumbnail([]byte(bad)); issue == nil {
			t.Fatal("unsafe thumbnail accepted")
		}
	}
}

type tripResult struct {
	ID      string   `json:"id"`
	Title   string   `json:"title"`
	Version int64    `json:"version"`
	Photos  []string `json:"photos"`
	Lines   []struct {
		ID     string `json:"id"`
		Origin string `json:"origin_id"`
		Status string `json:"status"`
		Day    string `json:"day"`
		Kind   string `json:"kind"`
		Amount int    `json:"amount_minor"`
		Splits []struct {
			Mine  bool `json:"mine"`
			Paid  int  `json:"paid_minor"`
			Share int  `json:"share_minor"`
		} `json:"splits"`
	} `json:"lines"`
}

func readTripTest(t *testing.T, c plannerClient, path string) tripResult {
	t.Helper()
	w := c.request("GET", path, "", -1, "")
	var got tripResult
	if w.Code != 200 || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") ||
		json.Unmarshal(w.Body.Bytes(), &got) != nil || got.ID == "" || got.Lines == nil || got.Photos == nil {
		t.Fatalf("trip: %d %s", w.Code, w.Body)
	}
	for _, secret := range []string{"account_id", "attachment", "note", "private-location", "私人备注", "member_id", "jpeg_base64"} {
		if strings.Contains(w.Body.String(), secret) {
			t.Fatal("private trip field leaked", secret)
		}
	}
	return got
}

func TestTripSharingAndPhotos(t *testing.T) {
	db, a, b := planningPair(t)
	personal := "/api/v1/books/" + a.session.DefaultBookID + "/trips"
	shared := pairBase + "trips"
	b.call(t, "GET", personal, "", -1, 404)
	b.call(t, "POST", personal, tripData, 0, 404)
	a.call(t, "POST", shared, tripData, -1, 400)
	key := store.NewID("trip")
	first := a.request("POST", shared, tripData, 0, key)
	replay := a.request("POST", shared, tripData, 0, key)
	var saved tripResult
	if first.Code != 200 || replay.Code != 200 || first.Body.String() != replay.Body.String() ||
		json.Unmarshal(first.Body.Bytes(), &saved) != nil || saved.Version != 1 || saved.ID == "" {
		t.Fatal("bad create or replay", first.Code, first.Body, replay.Code, replay.Body)
	}
	path := shared + "/" + saved.ID
	privatePath := personal + "/" + a.call(t, "POST", personal, tripData, 0, 200).ID
	photoBody := tripTestPhoto(tripTestJPEG(t, 32))
	a.call(t, "POST", privatePath+"/photos", photoBody, 1, 200)
	privatePic := readTripTest(t, a, privatePath).Photos[0]
	b.call(t, "GET", privatePath+"/photos/"+privatePic, "", -1, 404)
	b.call(t, "GET", path+"/photos/"+privatePic, "", -1, 404)
	b.call(t, "DELETE", path+"/photos/"+privatePic, "", 1, 404)
	if d := readTripTest(t, b, path); d.Title != "海边两日" || len(d.Photos) != 0 {
		t.Fatal("wrong trip", d)
	}
	// 同版本真正并发，不能默默覆盖另一方的修改。
	codes := make(chan int, 2)
	for _, c := range []plannerClient{a, b} {
		go func() { codes <- c.request("PUT", path, tripData, 1, "").Code }()
	}
	x, y := <-codes, <-codes
	if !(x == 200 && y == 409 || x == 409 && y == 200) {
		t.Fatal("concurrent trip edits", x, y)
	}
	b.call(t, "POST", path+"/photos", photoBody, 1, 409)
	a.call(t, "POST", path+"/photos", `{"attachment_id":"personal"}`, 2, 422)
	for i := int64(2); i < 14; i++ {
		b.call(t, "POST", path+"/photos", photoBody, i, 200)
	}
	a.call(t, "POST", path+"/photos", photoBody, 14, 422)
	d := readTripTest(t, a, path)
	if d.Version != 14 || len(d.Photos) != 12 {
		t.Fatal("unexpected photos", d)
	}
	picture := path + "/photos/" + d.Photos[0]
	photo := a.request("GET", picture, "", -1, "")
	if photo.Code != 200 || photo.Header().Get("Content-Type") != "image/jpeg" ||
		!strings.Contains(photo.Header().Get("Cache-Control"), "no-store") || strings.Contains(photo.Body.String(), "private-location") {
		t.Fatal("invalid shared picture", photo.Code)
	}
	b.call(t, "DELETE", picture, "", 14, 200)
	a.call(t, "GET", picture, "", -1, 404)
	if _, err := db.Exec("UPDATE members SET state='left' WHERE id='mb'"); err != nil {
		t.Fatal(err)
	}
	b.call(t, "GET", path+"/photos/"+d.Photos[1], "", -1, 403)
	b.call(t, "DELETE", path, "", 15, 403)
	a.call(t, "DELETE", path, "", 15, 200)
	a.call(t, "GET", path+"/photos/"+d.Photos[1], "", -1, 404)
	var seq, count int
	if err := db.QueryRow(`SELECT change_seq,(SELECT count(*) FROM trip_photos WHERE book_id='pair') FROM books WHERE id='pair'`).Scan(&seq, &count); err != nil || seq != 0 || count != 0 {
		t.Fatal("orphan photos or ledger changes", count, seq, err)
	}
}

func TestTripExpenseLifecycle(t *testing.T) {
	db, a, b := planningPair(t)
	const base = pairBase + "trips"
	path := base + "/" + a.call(t, "POST", base, tripData, 0, 200).ID
	other := base + "/" + a.call(t, "POST", base, tripData, 0, 200).ID
	entry := a.call(t, "POST", pairBase+"entries", `{"kind":"expense","amount_minor":8000,"occurred_at":"2025-01-30T16:00:00+08:00","merchant":"客轮","note":"私人备注","new_category":{"name":"渡船"},"splits":[{"member_id":"ma","paid_minor":8000,"share_minor":4000},{"member_id":"mb","share_minor":4000}]}`, -1, 201)
	main := pairBase + "entries/" + entry.ID
	link := path + "/entries/" + entry.ID
	candidates := base + "/expenses?from=2025-01-30&to=2025-01-30"
	res := b.request("GET", candidates, "", -1, "")
	if res.Code != 200 || !strings.Contains(res.Body.String(), "客轮") || strings.Contains(res.Body.String(), "私人备注") || strings.Contains(res.Body.String(), "account_id") {
		t.Fatal(res.Code, res.Body)
	}
	b.call(t, "PUT", link, `{"entry_version":99}`, 1, 409)
	b.call(t, "PUT", link, tripLink, 1, 200)
	a.call(t, "PUT", other+"/entries/"+entry.ID, tripLink, 1, 409)
	if got := a.request("GET", candidates, "", -1, ""); got.Code != 200 || strings.Contains(got.Body.String(), entry.ID) {
		t.Fatal("already linked expense selectable", got.Body)
	}
	var seq int64
	if err := db.QueryRow("SELECT change_seq FROM books WHERE id='pair'").Scan(&seq); err != nil || seq != entry.BookSeq {
		t.Fatal("trip changed ledger", seq, entry.BookSeq, err)
	}
	a.call(t, "POST", main+"/revisions", `{"reason":"更正","amount_minor":10000,"occurred_at":"2025-01-31T23:00:00+08:00","splits":[{"member_id":"ma","paid_minor":10000,"share_minor":5000},{"member_id":"mb","share_minor":5000}]}`, 1, 200)
	refund := b.call(t, "POST", main+"/refunds", `{"amount_minor":1000,"occurred_at":"2025-02-09T00:00:00+08:00","refund_member_id":"mb","note":"私人备注"}`, 2, 201)
	a.call(t, "PUT", path+"/entries/"+refund.ID, tripLink, 2, 404)
	d := readTripTest(t, b, path)
	if len(d.Lines) != 2 || d.Lines[0].Day != "2025-02-09" || d.Lines[0].Origin != entry.ID || d.Lines[0].Amount != 1000 || d.Lines[1].Amount != 10000 || d.Lines[1].Day != "2025-01-31" {
		t.Fatal("wrong latest revisions", d)
	}
	var paid, share int
	for _, line := range d.Lines {
		for _, s := range line.Splits {
			if s.Mine {
				paid += s.Paid
				share += s.Share
			}
		}
	}
	if paid != -1000 || share != 4500 {
		t.Fatal("refund sign or receiver lost", paid, share)
	}
	b.call(t, "POST", pairBase+"entries/"+refund.ID+"/void", `{"reason":"退错了"}`, 1, 200)
	if got := readTripTest(t, a, path); len(got.Lines) != 1 || got.Lines[0].Amount != 10000 {
		t.Fatal("voided refund counted", got)
	}
	a.call(t, "DELETE", link, "", 2, 200)
	if got := readTripTest(t, b, path); len(got.Lines) != 0 {
		t.Fatal("unlink failed", got)
	}
	a.call(t, "PUT", link, tripLink, 3, 409)
	a.call(t, "PUT", link, `{"entry_version":2}`, 3, 200)
	a.call(t, "POST", main+"/void", `{"reason":"取消出行"}`, 2, 200)
	if got := readTripTest(t, b, path); len(got.Lines) != 1 || got.Lines[0].Status != "voided" || len(got.Lines[0].Splits) != 0 {
		t.Fatal("voided splits counted", got)
	}
	a.call(t, "DELETE", path, "", 4, 200)
	var count, links int
	if err := db.QueryRow("SELECT (SELECT count(*) FROM entries WHERE book_id='pair'),(SELECT count(*) FROM trip_entries WHERE book_id='pair')").Scan(&count, &links); err != nil || count != 2 || links != 0 {
		t.Fatal("modified entries or orphan links", count, links, err)
	}
}

func TestTripPersonalIsolationAndPaging(t *testing.T) {
	db, a, b := planningPair(t)
	id := a.session.DefaultBookID
	base := "/api/v1/books/" + id + "/"
	var account string
	if err := db.QueryRow("SELECT id FROM accounts WHERE book_id=$1 LIMIT 1", id).Scan(&account); err != nil {
		t.Fatal(err)
	}
	entry := a.call(t, "POST", base+"entries", fmt.Sprintf(`{"kind":"expense","amount_minor":8200,"claim_minor":5000,"occurred_at":"2025-01-31T23:59:59.123456+08:00","account_id":%q,"new_category":{"name":"海岛"},"note":"私人备注"}`, account), -1, 201)
	path := base + "trips/" + a.call(t, "POST", base+"trips", tripData, 0, 200).ID
	pair := pairBase + "trips/" + a.call(t, "POST", pairBase+"trips", tripData, 0, 200).ID
	a.call(t, "PUT", pair+"/entries/"+entry.ID, tripLink, 1, 404)
	b.call(t, "PUT", pair+"/entries/"+entry.ID, tripLink, 1, 404)
	a.call(t, "PUT", path+"/entries/"+entry.ID, tripLink, 1, 200)
	a.call(t, "POST", base+"entries/"+entry.ID+"/reimbursements", fmt.Sprintf(`{"account_id":%q,"amount_minor":3000,"occurred_at":"2025-03-01T12:00:00+08:00","note":"私人备注"}`, account), 1, 201)
	d := readTripTest(t, a, path)
	if len(d.Lines) != 2 || d.Lines[0].Kind != "reimbursement" || d.Lines[0].Amount != 3000 || d.Lines[1].Amount != 8200 {
		t.Fatal("missing reimbursement", d)
	}
	b.call(t, "GET", path, "", -1, 404)
	a.call(t, "DELETE", path, "", 2, 200)
	a.call(t, "GET", base+"entries/"+entry.ID, "", -1, 200)
	if _, err := db.Exec(`INSERT INTO entries(id,book_id,kind) SELECT 'ticket_'||i,$1,'expense' FROM generate_series(1,30) i`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO entry_revisions(id,book_id,entry_id,revision,amount_minor,occurred_at)
        SELECT 'rev_'||i,$1,'ticket_'||i,1,120,'2025-01-31T23:59:59.123456+08:00' FROM generate_series(1,30) i`, id); err != nil {
		t.Fatal(err)
	}
	candidates := base + "trips/expenses?from=2025-01-31&to=2025-01-31"
	type page struct {
		Items  []tripResult `json:"items"`
		Cursor string       `json:"next_cursor"`
	}
	var first, second page
	w := a.request("GET", candidates, "", -1, "")
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &first) != nil || len(first.Items) != 30 || first.Cursor == "" {
		t.Fatal(w.Code, w.Body)
	}
	w = a.request("GET", candidates+"&cursor="+url.QueryEscape(first.Cursor), "", -1, "")
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &second) != nil || len(second.Items) != 1 || second.Cursor != "" {
		t.Fatal(w.Code, w.Body)
	}
	for _, item := range first.Items {
		if item.ID == second.Items[0].ID {
			t.Fatal("duplicate page boundary")
		}
	}
}
