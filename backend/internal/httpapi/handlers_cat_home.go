package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
	"github.com/2892862085/SwiftTally-app/backend/internal/service"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

// 可编辑的内容仅限小屋外观。不能上传鱼干数量、日期、目标进度或解锁状态。
type catStyle struct {
	Name      string `json:"name"`
	Collar    string `json:"collar"`
	Mat       string `json:"mat"`
	Furniture string `json:"furniture"`
}

type catHome struct {
	catStyle
	Version   int64  `json:"version"`
	Fish      int64  `json:"fish"`
	FishToday bool   `json:"fish_today"`
	HasWindow bool   `json:"has_window"`
	TimeOfDay string `json:"time_of_day"`
}

func (s *catStyle) validate() *domain.AppError {
	s.Name = strings.TrimSpace(s.Name)
	if s.Name == "" || utf8.RuneCountInString(s.Name) > 12 || strings.IndexFunc(s.Name, func(r rune) bool {
		return !unicode.IsPrint(r)
	}) >= 0 {
		return domain.ErrValidation("猫咪名字请填写 1 到 12 个可见字符")
	}
	if (s.Collar != "none" && s.Collar != "bow" && s.Collar != "bell") ||
		(s.Mat != "mint" && s.Mat != "peach" && s.Mat != "sky") ||
		(s.Furniture != "plant" && s.Furniture != "lamp" && s.Furniture != "books") {
		return domain.ErrValidation("请重新选择猫咪装扮和小屋摆件")
	}
	return nil
}

func catTimeOfDay(hour int) string {
	switch {
	case hour < 6 || hour >= 20:
		return "night"
	case hour < 11:
		return "morning"
	default:
		return "day"
	}
}

// 再次在同一条查询里校验当前成员；伙伴只能看到共同小屋，不能得知对方的个人进度。
const catHomeSQL = `SELECT COALESCE(h.name,'栗子'), COALESCE(h.collar,'none'),
    COALESCE(h.mat,'mint'), COALESCE(h.furniture,'plant'), COALESCE(h.version,0),
    (SELECT count(*) FROM cat_fish_days WHERE book_id=b.id),
    EXISTS(SELECT 1 FROM cat_fish_days WHERE book_id=b.id AND day=ledger_day(now(), b.timezone)),
    EXISTS(SELECT 1 FROM cat_windows WHERE book_id=b.id)
    FROM books b JOIN members m ON m.book_id=b.id
    LEFT JOIN cat_homes h ON h.book_id=b.id
    WHERE b.id=? AND m.id=? AND m.state='active' AND b.state IN ('active','inviting')`

func readCatHome(row *sql.Row, c service.Context) (catHome, *domain.AppError) {
	var h catHome
	err := row.Scan(&h.Name, &h.Collar, &h.Mat, &h.Furniture, &h.Version, &h.Fish, &h.FishToday, &h.HasWindow)
	if errors.Is(err, sql.ErrNoRows) {
		return h, domain.ErrNotVisible("当前小屋不可见")
	}
	if err != nil {
		return h, unavailable()
	}
	h.TimeOfDay = catTimeOfDay(store.Now().In(c.Loc()).Hour())
	return h, nil
}

func (s *Server) getCatHome(w http.ResponseWriter, r *http.Request) {
	sess, issue := s.requireSession(r)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	c, issue := s.requireBook(r, sess)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	h, issue := readCatHome(s.DB.QueryRowContext(r.Context(), s.DB.Rebind(catHomeSQL), c.BookID, c.MemberID), c)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	writeJSON(w, http.StatusOK, h)
}

func (s *Server) saveCatHome(w http.ResponseWriter, r *http.Request) {
	sess, issue := s.requireMutation(r)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	c, issue := s.requireBook(r, sess)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	expected, issue := requireIfMatch(r)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	raw := bodyBytes(r)
	var style catStyle
	if !decodePlanner(raw, &style) {
		writeError(w, r, domain.ErrValidation("只可修改猫咪名字、项圈、软垫和摆件"))
		return
	}
	if issue := style.validate(); issue != nil {
		writeError(w, r, issue)
		return
	}
	ctx := r.Context()
	// 初次布置时没有小屋行可锁；使用与记账一致的账本锁串行化双方首次布置。
	tx, scope := s.beginVersionedChange(w, r, sess, c, raw)
	if tx == nil {
		return
	}
	defer tx.Rollback()
	h, issue := readCatHome(tx.QueryRow(ctx, catHomeSQL, c.BookID, c.MemberID), c)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	if h.Version != expected {
		writeError(w, r, domain.ErrVersionConflict("小屋已有新布置，请重新查看后再修改", h.Version))
		return
	}
	h.catStyle = style
	err := tx.QueryRow(ctx, `INSERT INTO cat_homes(book_id,name,collar,mat,furniture,version)
        VALUES (?,?,?,?,?,1) ON CONFLICT (book_id) DO UPDATE
        SET name=EXCLUDED.name,collar=EXCLUDED.collar,mat=EXCLUDED.mat,
            furniture=EXCLUDED.furniture,version=cat_homes.version+1
        RETURNING version`, c.BookID, h.Name, h.Collar, h.Mat, h.Furniture).Scan(&h.Version)
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	response, err := json.Marshal(h)
	if err != nil || tx.WriteAudit(ctx, "cat_home.save", c.BookID, "ok", nil) != nil ||
		tx.FinishIdempotency(ctx, scope, http.StatusOK, response, c.BookID) != nil || tx.Commit() != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, h)
}
