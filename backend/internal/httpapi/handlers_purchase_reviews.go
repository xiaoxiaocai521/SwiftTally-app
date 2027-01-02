package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

// 以账本本地日历日计算。7 日购买的商品，14 日零点起可回访。
func purchaseCutoff(now time.Time, loc *time.Location) time.Time {
	d := now.In(loc)
	return time.Date(d.Year(), d.Month(), d.Day()-6, 0, 0, 0, 0, loc).UTC()
}

// 按当前版本核算，退款和报销回款可跨月。不返回账户、私人备注、标签或关联对象。
// 查询和提交复用同一口径，禁止给已撤销、已全退或尚未到期的支出打分。
const reviewCandidates = `SELECT e.id,e.current_version AS entry_version,r.occurred_at,r.merchant,
    COALESCE(cat.name,'未分类') AS category,
    r.amount_minor-COALESCE((SELECT sum(cr.amount_minor)
      FROM entries child JOIN entry_revisions cr ON cr.book_id=child.book_id
       AND cr.entry_id=child.id AND cr.revision=child.current_version
      WHERE child.book_id=e.book_id AND child.origin_id=e.id
        AND child.kind IN ('refund','reimbursement') AND child.status='posted'),0) AS net_minor,
    v.rating,v.version,v.updated_at
  FROM entry_revisions r JOIN entries e ON e.book_id=r.book_id AND e.id=r.entry_id
      AND e.current_version=r.revision
  LEFT JOIN categories cat ON cat.book_id=r.book_id AND cat.id=r.category_id
  LEFT JOIN purchase_reviews v ON v.book_id=e.book_id AND v.entry_id=e.id AND v.entry_version=e.current_version
  WHERE r.book_id=? AND r.occurred_at<? AND e.status='posted' AND NOT e.disputed AND e.kind='expense'`

// 未回访列表走时间索引，已回访项仅计算一次。分页式地做完一组再读取下一组。
const reviewsSQL = `WITH candidates AS NOT MATERIALIZED (` + reviewCandidates + `),
    pending AS (SELECT * FROM candidates WHERE version IS NULL AND net_minor>0
                 ORDER BY occurred_at DESC,id DESC LIMIT 10),
    rated AS MATERIALIZED (SELECT * FROM candidates WHERE version IS NOT NULL AND net_minor>0),
    history AS (SELECT * FROM rated ORDER BY updated_at DESC,id DESC LIMIT 20),
    stats AS (SELECT category,count(*) FILTER (WHERE rating='worth') AS worth,
             count(*) FILTER (WHERE rating='neutral') AS neutral,
             count(*) FILTER (WHERE rating='regret') AS regret
             FROM rated WHERE rating<>'skip' GROUP BY category)
  SELECT json_build_object(
    'pending',COALESCE((SELECT json_agg(p ORDER BY occurred_at DESC,id DESC) FROM pending p),'[]'),
    'history',COALESCE((SELECT json_agg(h ORDER BY updated_at DESC,id DESC) FROM history h),'[]'),
    'categories',COALESCE((SELECT json_agg(s ORDER BY (worth+neutral+regret) DESC,category) FROM stats s),'[]')
  )`

func (s *Server) listPurchaseReviews(w http.ResponseWriter, r *http.Request) {
	_, c, issue := s.plannerAccess(r, false)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	var result json.RawMessage
	if err := s.DB.QueryRowContext(r.Context(), s.DB.Rebind(reviewsSQL), c.BookID, purchaseCutoff(store.Now(), c.Loc())).Scan(&result); err != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, result)
}

func (s *Server) savePurchaseReview(w http.ResponseWriter, r *http.Request) {
	sess, c, issue := s.plannerAccess(r, false)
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
	var in struct {
		Rating       string `json:"rating"`
		EntryVersion int64  `json:"entry_version"`
		Net          int64  `json:"net_minor"`
	}
	if !decodePlanner(raw, &in) || in.EntryVersion < 1 || in.Net < 1 ||
		(in.Rating != "worth" && in.Rating != "neutral" && in.Rating != "regret" && in.Rating != "skip") {
		writeError(w, r, domain.ErrValidation("请核对购买记录，并选择值得、一般、后悔或跳过"))
		return
	}
	id := PathParam(r, "entry_id")
	tx, scope := s.beginVersionedChange(w, r, sess, c, raw)
	if tx == nil {
		return
	}
	defer tx.Rollback()
	ctx := r.Context()
	var version, revision, net int64
	err := tx.QueryRow(ctx, `SELECT COALESCE(version,0),entry_version,net_minor FROM (`+reviewCandidates+` AND e.id=?) c WHERE net_minor>0`, c.BookID, purchaseCutoff(store.Now(), c.Loc()), id).Scan(&version, &revision, &net)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, r, domain.ErrNotVisible("这笔支出当前不可回访"))
		return
	}
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	if version != expected || in.EntryVersion != revision || in.Net != net {
		writeError(w, r, domain.ErrVersionConflict("购买记录或回访有变化，请刷新后重新确认", version))
		return
	}
	err = tx.QueryRow(ctx, `INSERT INTO purchase_reviews(book_id,entry_id,entry_version,rating)
		VALUES(?,?,?,?) ON CONFLICT(book_id,entry_id,entry_version) DO UPDATE
		SET rating=EXCLUDED.rating,version=purchase_reviews.version+1,updated_at=now()
		RETURNING version`, c.BookID, id, revision, in.Rating).Scan(&version)
	out, _ := json.Marshal(map[string]int64{"version": version})
	if err != nil || tx.WriteAudit(ctx, "purchase_review.save", id, "ok", nil) != nil ||
		tx.FinishIdempotency(ctx, scope, http.StatusOK, out, id) != nil || tx.Commit() != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, json.RawMessage(out))
}
