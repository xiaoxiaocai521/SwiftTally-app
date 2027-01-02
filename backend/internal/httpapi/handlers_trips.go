package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"sort"
	"strings"
	"unicode"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
	"github.com/2892862085/SwiftTally-app/backend/internal/service"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

func (s *Server) registerTrips(rt *Router) {
	const base = "/api/v1/books/{book_id}/trips"
	const trip = base + "/{trip_id}"
	const link = trip + "/entries/{entry_id}"
	const photo = trip + "/photos/{photo_id}"
	rt.Handle("GET", base, s.listTrips)
	rt.Handle("GET", base+"/expenses", s.tripExpenses)
	rt.Handle("GET", trip, s.getTrip)
	rt.Handle("GET", photo, s.getTripPhoto)
	rt.Handle("POST", base, s.changeTrip("create"))
	rt.Handle("PUT", trip, s.changeTrip("edit"))
	rt.Handle("DELETE", trip, s.changeTrip("delete"))
	rt.Handle("PUT", link, s.changeTrip("link"))
	rt.Handle("DELETE", link, s.changeTrip("unlink"))
	rt.Handle("POST", trip+"/photos", s.changeTrip("add_photo"))
	rt.Handle("DELETE", photo, s.changeTrip("remove_photo"))
}

func (s *Server) tripAccess(w http.ResponseWriter, r *http.Request) (*service.ActiveSession, service.Context) {
	w.Header().Set("Cache-Control", "private, no-store")
	var sess *service.ActiveSession
	var c service.Context
	var issue *domain.AppError
	if r.Method == http.MethodGet {
		sess, issue = s.requireSession(r)
	} else {
		sess, issue = s.requireMutation(r)
	}
	if issue == nil {
		c, issue = s.requireBook(r, sess)
	}
	if issue == nil && !c.IsPair() && !(c.IsPersonal() && c.Role == service.RoleOwner) {
		issue = domain.ErrNotVisible("旅行账本不可见")
	}
	if issue != nil {
		writeError(w, r, issue)
		return nil, c
	}
	return sess, c
}

type tripStop struct {
	Day   string `json:"day"`
	Title string `json:"title"`
}

type tripPlan struct {
	Title     string     `json:"title"`
	Start     string     `json:"start_day"`
	End       string     `json:"end_day"`
	Budget    *int64     `json:"budget_minor"`
	Itinerary []tripStop `json:"itinerary"`
}

func decodeTripPlan(raw []byte) (tripPlan, *domain.AppError) {
	var p tripPlan
	if !decodePlanner(raw, &p) || !planDay(p.Start) || !planDay(p.End) || p.Start > p.End ||
		p.Budget == nil || *p.Budget < 0 || *p.Budget > domain.MaxPlanAmount || p.Itinerary == nil || len(p.Itinerary) > 64 {
		return p, domain.ErrValidation("请检查出行日期、预算和行程，最多安排 64 站")
	}
	p.Title = strings.TrimSpace(p.Title)
	if !validPlanText(p.Title, 48) || strings.IndexFunc(p.Title, unicode.IsControl) >= 0 {
		return p, domain.ErrValidation("请填写不超过 48 字的旅行名称")
	}
	for i := range p.Itinerary {
		stop := &p.Itinerary[i]
		stop.Title = strings.TrimSpace(stop.Title)
		if !planDay(stop.Day) || stop.Day < p.Start || stop.Day > p.End || !validPlanText(stop.Title, 100) || strings.IndexFunc(stop.Title, unicode.IsControl) >= 0 {
			return p, domain.ErrValidation("每站须在出行日期内，行程内容为 1 到 100 字")
		}
	}
	sort.SliceStable(p.Itinerary, func(i, j int) bool { return p.Itinerary[i].Day < p.Itinerary[j].Day })
	return p, nil
}

func tripRowError(err error) *domain.AppError {
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrNotVisible("旅行或关联内容不存在")
	}
	if err != nil {
		return unavailable()
	}
	return nil
}

// 所有改动只锁定和递增旅行版本，不改账本序号、原单、分摊或结算依据。
func (s *Server) changeTrip(action string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		sess, c := s.tripAccess(w, r)
		if sess == nil {
			return
		}
		expected, issue := requireIfMatch(r)
		if issue != nil {
			writeError(w, r, issue)
			return
		}

		id, entryID, photoID := PathParam(r, "trip_id"), PathParam(r, "entry_id"), PathParam(r, "photo_id")
		raw := bodyBytes(r)
		var p tripPlan
		var link struct {
			Version int64 `json:"entry_version"`
		}
		var photo []byte
		switch action {
		case "create", "edit":
			p, issue = decodeTripPlan(raw)
		case "link":
			if !decodePlanner(raw, &link) || link.Version <= 0 {
				issue = domain.ErrValidation("请核对要关联的支出版本")
			}
		case "add_photo":
			// 无效或过大图片在账本锁外拒绝，不能用图片处理拖住其他记账请求。
			photo, issue = tripThumbnail(raw)
		default:
			if len(raw) != 0 || r.ContentLength > 0 {
				issue = domain.ErrValidation("移除操作无需提交额外内容")
			}
		}
		if issue != nil {
			writeError(w, r, issue)
			return
		}

		ctx := r.Context()
		tx, scope := s.beginVersionedChange(w, r, sess, c, raw)
		if tx == nil {
			return
		}
		defer tx.Rollback()
		var current int64
		if action == "create" {
			id = store.NewID("trip")
		} else {
			err := tx.QueryRow(ctx, "SELECT version FROM trips WHERE book_id=? AND id=? FOR UPDATE", c.BookID, id).Scan(&current)
			if issue := tripRowError(err); issue != nil {
				writeError(w, r, issue)
				return
			}
		}
		if current != expected {
			writeError(w, r, domain.ErrVersionConflict("旅行已更新，请重新查看后再修改", current))
			return
		}
		var err error
		next := current + 1
		switch action {
		case "create", "edit":
			stops, _ := json.Marshal(p.Itinerary)
			if action == "create" {
				_, err = tx.Exec(ctx, `INSERT INTO trips (book_id,id,title,start_day,end_day,budget_minor,itinerary)
                    VALUES (?,?,?,?,?,?,?::jsonb)`, c.BookID, id, p.Title, p.Start, p.End, *p.Budget, string(stops))
			} else {
				_, err = tx.Exec(ctx, `UPDATE trips SET title=?,start_day=?,end_day=?,budget_minor=?,itinerary=?::jsonb,version=?
                    WHERE book_id=? AND id=?`, p.Title, p.Start, p.End, *p.Budget, string(stops), next, c.BookID, id)
			}
		case "delete":
			_, err = tx.Exec(ctx, "DELETE FROM trips WHERE book_id=? AND id=?", c.BookID, id)
			next = 0
		default:
			issue = changeTripResource(ctx, tx, action, id, entryID, photoID, link.Version, photo)
			if issue != nil {
				writeError(w, r, issue)
				return
			}
			_, err = tx.Exec(ctx, "UPDATE trips SET version=? WHERE book_id=? AND id=?", next, c.BookID, id)
		}
		receipt := map[string]any{"id": id, "version": next}
		response, _ := json.Marshal(receipt)
		if err != nil || tx.WriteAudit(ctx, "trip."+action, id, "ok", nil) != nil ||
			tx.FinishIdempotency(ctx, scope, http.StatusOK, response, id) != nil || tx.Commit() != nil {
			writeError(w, r, unavailable())
			return
		}
		writeJSON(w, http.StatusOK, receipt)
	}
}

func changeTripResource(ctx context.Context, tx *store.Tx, action, tripID, entryID, photoID string, version int64, photo []byte) *domain.AppError {
	bookID := tx.BookID()
	var touched string
	switch action {
	case "link":
		var current int64
		err := tx.QueryRow(ctx, `SELECT current_version FROM entries WHERE book_id=? AND id=?
            AND kind='expense' AND status='posted' AND NOT disputed FOR UPDATE`, bookID, entryID).Scan(&current)
		if issue := tripRowError(err); issue != nil {
			return issue
		}
		if current != version {
			return domain.ErrVersionConflict("支出已更正，请重新选择", current)
		}
		err = tx.QueryRow(ctx, `INSERT INTO trip_entries(book_id,trip_id,entry_id) VALUES (?,?,?)
            ON CONFLICT DO NOTHING RETURNING entry_id`, bookID, tripID, entryID).Scan(&touched)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.NewError(domain.CodeDependencyConflict, "此支出已关联旅行，请先解除原关联")
		}
		return tripRowError(err)
	case "unlink":
		return tripRowError(tx.QueryRow(ctx, `DELETE FROM trip_entries WHERE book_id=? AND trip_id=? AND entry_id=?
            RETURNING entry_id`, bookID, tripID, entryID).Scan(&touched))
	case "add_photo":
		err := tx.QueryRow(ctx, `INSERT INTO trip_photos(book_id,trip_id,id,jpeg)
            SELECT ?,?,?,? WHERE (SELECT count(*) FROM trip_photos WHERE book_id=? AND trip_id=?) < 12
            RETURNING id`, bookID, tripID, store.NewID("pic"), photo, bookID, tripID).Scan(&touched)
		if errors.Is(err, sql.ErrNoRows) {
			return domain.ErrValidation("每趟旅行最多添加 12 张照片")
		}
		return tripRowError(err)
	case "remove_photo":
		return tripRowError(tx.QueryRow(ctx, `DELETE FROM trip_photos WHERE book_id=? AND trip_id=? AND id=?
            RETURNING id`, bookID, tripID, photoID).Scan(&touched))
	}
	return unavailable()
}
