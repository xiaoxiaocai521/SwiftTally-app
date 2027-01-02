package httpapi

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image/jpeg"
	"net/http"
	"strings"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
)

// $1 为账本、$2 为当前成员。在实际读取数据（尤其是照片）的快照内再次核对权限。
const tripAccessSQL = `SELECT b.id,b.timezone FROM books b
    JOIN members m ON m.book_id=b.id
    WHERE b.id=$1 AND m.id=$2 AND b.state IN ('active','inviting') AND m.state='active'
      AND (b.kind='pair' OR (b.kind='personal' AND m.role='owner'))`

func (s *Server) listTrips(w http.ResponseWriter, r *http.Request) {
	sess, c := s.tripAccess(w, r)
	if sess == nil {
		return
	}
	var items json.RawMessage
	err := s.DB.QueryRowContext(r.Context(), `WITH visible AS (`+tripAccessSQL+`)
        SELECT COALESCE(json_agg(json_build_object('id',t.id,'title',t.title,'start_day',t.start_day,
           'end_day',t.end_day,'version',t.version,'budget_minor',t.budget_minor)
           ORDER BY t.start_day DESC,t.id),'[]'::json)
        FROM visible b JOIN trips t ON b.id=t.book_id`, c.BookID, c.MemberID).Scan(&items)
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// 单条查询的一致快照。原单按关联查、退款和报销按 origin_id 查，不按旅行月份截断。
// 作废原单仍可解除关联；无效子单不计。分摊使用与 member_totals 相同的符号和争议规则。
// 只投影必要的展示字段，不读取私人账户、备注、标签、附件或用户身份。
const tripDetailSQL = `WITH visible AS (` + tripAccessSQL + `),
 roots AS MATERIALIZED (
    SELECT e.book_id,e.id,e.current_version,e.kind,e.status,e.disputed
    FROM visible b JOIN trip_entries l ON l.book_id=b.id AND l.trip_id=$3
    JOIN entries e ON (e.book_id,e.id)=(l.book_id,l.entry_id)
    WHERE e.kind='expense'
 ), lines AS (
    SELECT e.*,NULL::text AS origin_id FROM roots e
    UNION ALL
    SELECT ch.book_id,ch.id,ch.current_version,ch.kind,ch.status,ch.disputed,ch.origin_id
    FROM roots e JOIN entries ch ON (ch.book_id,ch.origin_id)=(e.book_id,e.id)
    WHERE e.status='posted' AND ch.kind IN ('refund','reimbursement') AND ch.status='posted'
 )
 SELECT json_build_object('id',t.id,'version',t.version,'title',t.title,'start_day',t.start_day,
    'end_day',t.end_day,'budget_minor',t.budget_minor,'itinerary',t.itinerary,
    'photos',ARRAY(SELECT id FROM trip_photos WHERE book_id=t.book_id AND trip_id=t.id ORDER BY created_at,id),
    'lines',COALESCE((
       SELECT json_agg(json_build_object('id',e.id,'origin_id',e.origin_id,'kind',e.kind,
          'status',e.status,'disputed',e.disputed,'day',ledger_day(r.occurred_at,b.timezone),
          'version',e.current_version,'amount_minor',r.amount_minor,
          'merchant',r.merchant,'category',COALESCE(cat.name,''),
          'splits',COALESCE((
             SELECT json_agg(json_build_object('mine',sp.member_id=$2,'paid_minor',sp.paid_minor,
                'share_minor',sp.share_minor) ORDER BY sp.member_id)
             FROM splits sp WHERE sp.book_id=e.book_id AND sp.revision_id=r.id
                AND e.status='posted' AND NOT e.disputed AND e.kind IN ('expense','refund')
          ),'[]'::json)) ORDER BY r.occurred_at DESC,e.id DESC)
       FROM lines e JOIN entry_revisions r ON (r.book_id,r.entry_id,r.revision)=(e.book_id,e.id,e.current_version)
       LEFT JOIN categories cat ON (cat.book_id,cat.id)=(r.book_id,r.category_id)
    ),'[]'::json))
 FROM visible b JOIN trips t ON t.book_id=b.id AND t.id=$3`

func (s *Server) getTrip(w http.ResponseWriter, r *http.Request) {
	sess, c := s.tripAccess(w, r)
	if sess == nil {
		return
	}
	var trip json.RawMessage
	err := s.DB.QueryRowContext(r.Context(), tripDetailSQL, c.BookID, c.MemberID, PathParam(r, "trip_id")).Scan(&trip)
	if issue := tripRowError(err); issue != nil {
		writeError(w, r, issue)
		return
	}
	writeJSON(w, http.StatusOK, trip)
}

// 在账本时区内按闭区间查询，不限于行程内（可关联提前买的机票）。只返回未关联原单。
func (s *Server) tripExpenses(w http.ResponseWriter, r *http.Request) {
	sess, c := s.tripAccess(w, r)
	if sess == nil {
		return
	}
	q := r.URL.Query()
	from, to := q.Get("from"), q.Get("to")
	if !planDay(from) || !planDay(to) || from > to {
		writeError(w, r, domain.ErrValidation("请选择正确的支出起止日期"))
		return
	}
	loc := c.Loc()
	start, _ := time.ParseInLocation(time.DateOnly, from, loc)
	end, _ := time.ParseInLocation(time.DateOnly, to, loc)
	query := `WITH visible AS (` + tripAccessSQL + `)
        SELECT e.id,e.current_version,r.occurred_at,r.merchant,COALESCE(cat.name,''),r.amount_minor
        FROM visible b JOIN entry_revisions r ON r.book_id=b.id
        JOIN entries e ON (r.book_id,r.entry_id,r.revision)=(e.book_id,e.id,e.current_version)
        LEFT JOIN categories cat ON (cat.book_id,cat.id)=(r.book_id,r.category_id)
        WHERE e.status='posted' AND NOT e.disputed AND e.kind='expense'
          AND r.occurred_at>=$3 AND r.occurred_at<$4
          AND NOT EXISTS(SELECT 1 FROM trip_entries l WHERE l.book_id=r.book_id AND l.entry_id=r.entry_id)`
	args := []any{c.BookID, c.MemberID, start, end.AddDate(0, 0, 1)}
	digest := hashFilter("trips|" + c.MemberID + "|" + from + "|" + to)
	if cursor := q.Get("cursor"); cursor != "" {
		key, issue := decodeCursor(cursor, c.BookID, digest)
		if issue != nil {
			writeError(w, r, issue)
			return
		}
		stamp, id, ok := strings.Cut(key, "|")
		at, err := time.Parse(time.RFC3339Nano, stamp)
		if !ok || id == "" || err != nil {
			writeError(w, r, domain.NewError(domain.CodeCursorExpired, "支出游标无效"))
			return
		}
		query += " AND (r.occurred_at,r.entry_id)<($5,$6)"
		args = append(args, at, id)
	}
	rows, err := s.DB.QueryContext(r.Context(), query+" ORDER BY r.occurred_at DESC,r.entry_id DESC LIMIT 31", args...)
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	defer rows.Close()
	items := make([]map[string]any, 0, 30)
	out := map[string]any{}
	var key string
	for rows.Next() {
		if len(items) == 30 {
			out["next_cursor"] = encodeCursor(c.BookID, digest, key)
			break
		}
		var id, merchant, category string
		var version, amount int64
		var at time.Time
		if err := rows.Scan(&id, &version, &at, &merchant, &category, &amount); err != nil {
			writeError(w, r, unavailable())
			return
		}
		items = append(items, map[string]any{"id": id, "version": version, "day": at.In(loc).Format(time.DateOnly),
			"merchant": merchant, "category": category, "amount_minor": amount})
		key = at.UTC().Format(time.RFC3339Nano) + "|" + id
	}
	if rows.Err() != nil {
		writeError(w, r, unavailable())
		return
	}
	out["items"] = items
	writeJSON(w, http.StatusOK, out)
}

// 客户端只发小图；不信任 MIME 或 EXIF。先限制字节数和长宽，再解码并重编码像素。
func tripThumbnail(raw []byte) ([]byte, *domain.AppError) {
	const maxBytes = 256 << 10
	invalid := domain.ErrValidation("请上传不超过 256 KiB、长边不超过 768 像素的 JPEG 缩略图")
	var in struct {
		JPEG string `json:"jpeg_base64"`
	}
	if !decodePlanner(raw, &in) || len(in.JPEG) > base64.StdEncoding.EncodedLen(maxBytes) {
		return nil, invalid
	}
	data, err := base64.StdEncoding.Strict().DecodeString(in.JPEG)
	if err != nil || len(data) > maxBytes {
		return nil, invalid
	}
	config, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width < 1 || config.Height < 1 || config.Width > 768 || config.Height > 768 {
		return nil, invalid
	}
	img, err := jpeg.Decode(bytes.NewReader(data))
	if err != nil {
		return nil, invalid
	}
	var buf bytes.Buffer
	if jpeg.Encode(&buf, img, &jpeg.Options{Quality: 78}) != nil || buf.Len() > maxBytes {
		return nil, invalid
	}
	return buf.Bytes(), nil
}

func (s *Server) getTripPhoto(w http.ResponseWriter, r *http.Request) {
	sess, c := s.tripAccess(w, r)
	if sess == nil {
		return
	}
	var jpeg []byte
	err := s.DB.QueryRowContext(r.Context(), `WITH visible AS (`+tripAccessSQL+`)
        SELECT p.jpeg FROM visible b JOIN trip_photos p ON p.book_id=b.id
        WHERE p.trip_id=$3 AND p.id=$4`, c.BookID, c.MemberID, PathParam(r, "trip_id"), PathParam(r, "photo_id")).Scan(&jpeg)
	if issue := tripRowError(err); issue != nil {
		writeError(w, r, issue)
		return
	}
	w.Header().Set("Content-Type", "image/jpeg")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cross-Origin-Resource-Policy", "same-origin")
	_, _ = w.Write(jpeg)
}
