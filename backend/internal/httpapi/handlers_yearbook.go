package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
)

// 与流水查询一样，按账本当地的一月一日划分半开区间。保留 occurred_at 上的索引。
func yearbookBounds(values []string, loc *time.Location) (time.Time, time.Time, bool) {
	if len(values) != 1 || len(values[0]) != 4 {
		return time.Time{}, time.Time{}, false
	}
	year, err := strconv.Atoi(values[0])
	if err != nil || year < 1000 {
		return time.Time{}, time.Time{}, false
	}
	start := time.Date(year, time.January, 1, 0, 0, 0, 0, loc)
	return start, start.AddDate(1, 0, 0), true
}

func (s *Server) getYearbook(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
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
	start, end, ok := yearbookBounds(r.URL.Query()["year"], c.Loc())
	if !ok {
		writeError(w, r, domain.ErrValidation("请指定一个四位年份"))
		return
	}
	var report json.RawMessage
	err := s.DB.QueryRowContext(r.Context(), yearbookSQL, c.BookID, c.MemberID, c.UserID, start.UTC(), end.UTC(), start.Year()).Scan(&report)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, r, domain.ErrNotVisible("当前账本不可见"))
		return
	}
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, report)
}

// 账本权限、流水、目标和约会都在同一快照内读取。只选择允许展示的字段，
// 不联接付款人、账户、私人备注或 planner_links；一次约会有几笔付款也只算一次。
// 汇总金额在 PostgreSQL 内精确求和，按十进制分字符串返回（可超出 JS 安全整数）。
const yearbookSQL = `
WITH scope AS (
    SELECT b.id, b.kind, b.timezone
    FROM books b JOIN members m ON m.book_id=b.id
    WHERE b.id=$1 AND m.id=$2 AND m.user_id=$3 AND m.state='active'
      AND b.state IN ('active','inviting')
      AND (b.kind='pair' OR (b.kind='personal' AND b.owner_id=$3 AND m.role='owner'))
), ledger AS (
    SELECT e.kind, r.amount_minor, r.category_id, ledger_day(r.occurred_at,b.timezone) AS day
    FROM scope b JOIN entry_revisions r ON r.book_id=b.id
    JOIN entries e ON (e.book_id,e.id,e.current_version)=(r.book_id,r.entry_id,r.revision)
    WHERE r.book_id=$1 AND r.occurred_at >= $4 AND r.occurred_at < $5
      AND e.status='posted' AND e.kind IN ('expense','income','refund','reimbursement')
), totals AS (
    SELECT count(*) AS entries, count(DISTINCT day) AS days,
        COALESCE(sum(amount_minor) FILTER (WHERE kind='income'),0)::text AS income_minor,
        COALESCE(sum(amount_minor) FILTER (WHERE kind='expense'),0)::text AS expense_minor,
        COALESCE(sum(amount_minor) FILTER (WHERE kind='refund'),0)::text AS refund_minor,
        COALESCE(sum(amount_minor) FILTER (WHERE kind='reimbursement'),0)::text AS reimbursement_minor
    FROM ledger
), months AS (
    SELECT extract(month FROM day)::int AS month, count(*) AS entries
    FROM ledger GROUP BY 1
), categories_ranked AS (
    SELECT category_id, sum(amount_minor) AS total
    FROM ledger WHERE kind='expense'
    GROUP BY category_id ORDER BY total DESC, category_id LIMIT 5
), changes AS (
    SELECT ev.goal_id, ev.created_at, ev.id,
        CASE WHEN ev.type IN ('release','move') THEN -abs(ev.delta_minor) ELSE ev.delta_minor END AS delta
    FROM scope b JOIN goal_events ev ON ev.book_id=b.id
    WHERE ev.book_id=$1 AND ev.created_at >= $4 AND ev.created_at < $5
), balances AS (
    -- 仅对今年有事件的储蓄目标回看历史，防止把取回后再次存满算成新的达标。
    SELECT g.id, g.name, g.target_minor, ev.created_at,
        sum(CASE WHEN ev.type IN ('release','move') THEN -abs(ev.delta_minor) ELSE ev.delta_minor END)
            OVER (PARTITION BY g.id ORDER BY ev.created_at, ev.id) AS reserved
    FROM (SELECT DISTINCT goal_id FROM changes) a
    JOIN goals g ON g.book_id=$1 AND g.id=a.goal_id
    JOIN goal_events ev ON (ev.book_id,ev.goal_id)=(g.book_id,g.id)
    WHERE ev.created_at < $5 AND g.mode IN ('saving','combo') AND g.state<>'pending' AND g.target_minor>0
), reached AS (
    SELECT id, name, min(created_at) AS first_at
    FROM balances WHERE reserved>=target_minor GROUP BY id,name
    HAVING min(created_at) >= $4
), dates AS (
    SELECT p.id, p.data->>'day' AS day,
        (p.data->'wish'='true'::jsonb AND cardinality(p.likes)>=2) AS mutual,
        NULLIF(regexp_replace(p.data->>'memory','^[[:space:]]+|[[:space:]]+$','','g'),'') AS memory
    FROM scope b JOIN planner_items p ON p.book_id=b.id
    WHERE b.kind='pair' AND p.kind='date' AND p.data->'done'='true'::jsonb
      AND left(p.data->>'day',4)=($6::int)::text
      AND p.data->>'day'<=to_char(ledger_day(now(),b.timezone),'YYYY-MM-DD')
)
SELECT json_build_object(
    'year',$6::int, 'kind',b.kind, 'totals',row_to_json(t),
    'months',COALESCE((SELECT json_agg(m ORDER BY month) FROM months m),'[]'::json),
    'categories',COALESCE((SELECT json_agg(json_build_object(
        'name',COALESCE(c.name,'未分类'),'amount_minor',r.total::text) ORDER BY r.total DESC,r.category_id)
        FROM categories_ranked r LEFT JOIN categories c ON c.book_id=b.id AND c.id=r.category_id),'[]'::json),
    'goal_events',(SELECT count(*) FROM changes),
    'reserved_delta_minor',(SELECT COALESCE(sum(delta),0)::text FROM changes),
    'reached',(SELECT count(*) FROM reached),
    'milestones',COALESCE((SELECT json_agg(json_build_object(
        'name',g.name,'day',ledger_day(g.first_at,b.timezone)) ORDER BY g.first_at,g.id)
        FROM (SELECT * FROM reached ORDER BY first_at,id LIMIT 6) g),'[]'::json),
    'pair',CASE WHEN b.kind='pair' THEN (SELECT json_build_object(
        'dates',count(*), 'wishes',count(*) FILTER (WHERE mutual), 'memory_count',count(memory),
        'memories',COALESCE((SELECT json_agg(json_build_object('day',d.day,'memory',d.memory) ORDER BY d.day DESC,d.id)
            FROM (SELECT * FROM dates WHERE memory IS NOT NULL ORDER BY day DESC,id LIMIT 12) d),'[]'::json)
        ) FROM dates) END
) FROM scope b CROSS JOIN totals t`
