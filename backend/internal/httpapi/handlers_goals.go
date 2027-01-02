package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
	"github.com/2892862085/SwiftTally-app/backend/internal/service"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

// 按事件类型决定方向。旧版的 release 已经是负数，不能再减一次负数。
const goalReservedSQL = `COALESCE(SUM(CASE WHEN type IN ('release','move')
    THEN -ABS(delta_minor) ELSE delta_minor END),0)`

// 审批过期与拒绝一样只作归档展示，不允许从“重新开启”绕过审批。
const goalStateSQL = `CASE WHEN g.state='pending' AND (ap.status='expired' OR
    (ap.status='pending' AND ap.expires_at<=now())) THEN 'archived' ELSE g.state END`

// 列表与详情从同一快照读取目标、审批及本人承诺。旧版私人承诺不返回比例或对方金额。
const goalSelect = `SELECT g.id,g.name,g.mode,g.target_minor,g.cap_minor,g.deadline,g.priority,
    ` + goalStateSQL + `,g.version,
    (SELECT ` + goalReservedSQL + ` FROM goal_events WHERE book_id=g.book_id AND goal_id=g.id),
    (SELECT COALESCE(SUM(a.amount_minor),0) FROM allocations a
        JOIN entry_revisions rv ON rv.id=a.revision_id
        JOIN entries e ON e.id=rv.entry_id AND e.book_id=rv.book_id
        WHERE a.book_id=g.book_id AND a.goal_id=g.id AND e.status='posted'),
    (SELECT COALESCE(SUM(pledge_minor),0) FROM goal_members
        WHERE book_id=g.book_id AND goal_id=g.id AND published),
    mine.pledge_percent,mine.pledge_minor,` + approvalStatusSQL + `
    FROM goals g
    LEFT JOIN goal_members mine ON mine.goal_id=g.id AND mine.book_id=g.book_id AND mine.member_id=?
    LEFT JOIN approvals ap ON ap.book_id=g.book_id AND ap.kind='goal' AND ap.subject_id=g.id
    WHERE g.book_id=?`

func (s *Server) listGoals(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireSession(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	limit, appErr := parseLimit(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	query := goalSelect
	args := []any{c.MemberID, c.BookID}
	if v := r.URL.Query().Get("state"); v != "" {
		query += ` AND ` + goalStateSQL + ` = ?`
		args = append(args, v)
	}
	query += ` ORDER BY g.priority DESC, g.created_at DESC, g.id LIMIT ?`
	args = append(args, limit)
	rows, err := s.DB.QueryContext(r.Context(), s.DB.Rebind(query), args...)
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		gv, issue := scanGoal(rows, c)
		if issue != nil {
			writeError(w, r, issue)
			return
		}
		items = append(items, gv)
	}
	if rows.Err() != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) loadGoalView(r *http.Request, c service.Context, goalID string) (map[string]any, *domain.AppError) {
	return scanGoal(s.DB.QueryRowContext(r.Context(), s.DB.Rebind(goalSelect+" AND g.id=?"),
		c.MemberID, c.BookID, goalID), c)
}

func scanGoal(row interface{ Scan(...any) error }, c service.Context) (map[string]any, *domain.AppError) {
	var id, name, mode, state string
	var target, cap, priority, version, reserved, spent, published int64
	var deadline sql.NullTime
	var percent, myAmount sql.NullInt64
	var status sql.NullString
	err := row.Scan(&id, &name, &mode, &target, &cap, &deadline, &priority, &state, &version,
		&reserved, &spent, &published, &percent, &myAmount, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, domain.ErrNotVisible("目标不存在")
	}
	if err != nil {
		return nil, unavailable()
	}
	m := map[string]any{
		"id": id, "name": name, "mode": mode,
		"target_minor": target, "cap_minor": cap,
		"priority": priority, "state": state, "version": version,
		"reserved_minor": reserved, "spent_minor": spent, "remaining_minor": target - reserved,
	}
	if deadline.Valid {
		m["deadline"] = store.FormatDate(deadline.Time)
	}
	if c.IsPair() {
		m["published_pledge_minor"] = published
		if status.Valid {
			m["pledge_status"] = status.String
		}
		if percent.Valid {
			m["my_pledge_percent"] = percent.Int64
			m["my_pledge_minor"] = myAmount.Int64
			m["partner_pledge_minor"] = target - myAmount.Int64
		}
	}
	return m, nil
}

func (s *Server) createGoal(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireMutation(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	var in struct {
		Name          string              `json:"name"`
		Mode          string              `json:"mode"`
		TargetMinor   int64               `json:"target_minor"`
		CapMinor      int64               `json:"cap_minor,omitempty"`
		Deadline      string              `json:"deadline,omitempty"`
		Priority      int                 `json:"priority,omitempty"`
		PledgeMinor   int64               `json:"pledge_minor,omitempty"`
		PledgePercent *int64              `json:"pledge_percent,omitempty"`
		PublishPledge bool                `json:"publish_pledge,omitempty"`
		Wish          *service.PlannerRef `json:"wish,omitempty"`
	}
	raw, appErr := readBodyInto(r, &in)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	if in.Name == "" {
		writeError(w, r, domain.ErrValidation("name 必填").
			WithField("/name", "REQUIRED", "名称必填"))
		return
	}
	if in.Mode != "saving" && in.Mode != "spending" && in.Mode != "combo" {
		writeError(w, r, domain.ErrValidation("mode 须为 saving、spending 或 combo").
			WithField("/mode", "ENUM", "mode 取值不合法"))
		return
	}
	if in.Wish != nil && (!c.IsPair() || in.Mode != "saving" || in.PledgePercent == nil) {
		writeError(w, r, invalid("共同心愿需要双方分别确认存钱承诺"))
		return
	}
	if in.TargetMinor < 0 || in.CapMinor < 0 || in.PledgeMinor < 0 || in.PledgeMinor > in.TargetMinor ||
		in.TargetMinor > domain.MaxSafeMinor || in.CapMinor > domain.MaxSafeMinor {
		writeError(w, r, invalid("目标金额超出范围或个人承诺超过目标额"))
		return
	}
	if p := in.PledgePercent; p != nil && (!c.IsPair() || in.Mode == "spending" || in.TargetMinor == 0 ||
		*p < 0 || *p > 100 || in.PledgeMinor != 0 || in.PublishPledge) {
		writeError(w, r, invalid("共同存钱目标须单独填写 0 至 100 的整数比例").
			WithField("/pledge_percent", "INVALID", "请核对共同目标金额和出资比例"))
		return
	}
	var deadline any
	if in.Deadline != "" {
		d, err := store.ParseDate(in.Deadline)
		if err != nil {
			writeError(w, r, domain.ErrValidation("deadline 须为 YYYY-MM-DD").
				WithField("/deadline", "FORMAT", "日期格式错误"))
			return
		}
		deadline = d
	}

	ctx := r.Context()
	tx, scope := s.beginVersionedChange(w, r, sess, c, raw)
	if tx == nil {
		return
	}
	defer tx.Rollback()

	goalID := store.NewID("goal")
	state := "active"
	var partnerID, reviewer string
	if c.IsPair() && (in.PledgePercent != nil || in.PledgeMinor > 0) {
		state = "pending"
		// 只有恰好两名已激活成员时才能提出承诺，审核人永远由服务端指定。
		err := tx.QueryRow(ctx, `SELECT min(id),min(user_id) FROM members
			WHERE book_id=? AND state='active' AND id<>? HAVING count(*)=1`,
			c.BookID, c.MemberID).Scan(&partnerID, &reviewer)
		if errors.Is(err, sql.ErrNoRows) {
			writeError(w, r, invalid("请先完成情侣配对，再发起共同目标承诺"))
			return
		}
		if err != nil {
			writeError(w, r, unavailable())
			return
		}
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO goals (id, book_id, name, mode, target_minor, cap_minor,
		                    deadline, priority, state, version, created_at, created_by)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
		goalID, c.BookID, in.Name, in.Mode, in.TargetMinor, in.CapMinor,
		deadline, in.Priority, state, store.Now(), sess.UserID); err != nil {
		writeError(w, r, unavailable())
		return
	}
	if in.Wish != nil {
		if issue := linkPlannerGoal(ctx, tx, c, *in.Wish, goalID, "", in.Name, in.TargetMinor); issue != nil {
			writeError(w, r, issue)
			return
		}
	}
	summary := "请确认共同目标「" + in.Name + "」。"
	if in.PledgePercent != nil {
		p := *in.PledgePercent
		amounts := domain.SplitEqual(in.TargetMinor, []int64{p, 100 - p}, 0)
		// 两人都可查阅提案，但审批通过前不把这两笔计入已公开承诺汇总。
		if _, err := tx.Exec(ctx, `INSERT INTO goal_members
			(id,book_id,goal_id,member_id,pledge_minor,pledge_percent)
			VALUES (?,?,?,?,?,?), (?,?,?,?,?,?)`,
			store.NewID("gmb"), c.BookID, goalID, c.MemberID, amounts[0], p,
			store.NewID("gmb"), c.BookID, goalID, partnerID, amounts[1], 100-p); err != nil {
			writeError(w, r, unavailable())
			return
		}
		summary = fmt.Sprintf("共同目标「%s」：发起人承诺 %d%%（¥%s），另一方承诺 %d%%（¥%s），请确认。",
			in.Name, p, domain.MinorToYuanString(amounts[0]), 100-p, domain.MinorToYuanString(amounts[1]))
	} else if in.PledgeMinor > 0 {
		if _, err := tx.Exec(ctx, `INSERT INTO goal_members
			(id,book_id,goal_id,member_id,pledge_minor,published) VALUES (?,?,?,?,?,?)`,
			store.NewID("gmb"), c.BookID, goalID, c.MemberID, in.PledgeMinor, in.PublishPledge); err != nil {
			writeError(w, r, unavailable())
			return
		}
	}
	status := http.StatusCreated
	var response map[string]any
	if state == "pending" {
		status = http.StatusAccepted
		id := store.NewID("apr")
		expires := store.Now().Add(7 * 24 * time.Hour)
		if _, err := tx.Exec(ctx, `INSERT INTO approvals
			(id,book_id,kind,subject_id,subject_version,initiator_id,reviewer_id,summary,expires_at)
			VALUES (?,?,'goal',?,1,?,?,?,?)`, id, c.BookID, goalID, sess.UserID, reviewer, summary, expires); err != nil {
			writeError(w, r, unavailable())
			return
		}
		response = map[string]any{
			"id": id, "kind": "goal", "subject_id": goalID, "subject_version": 1,
			"initiator_id": sess.UserID, "reviewer_id": reviewer, "status": "pending",
			"summary": summary, "expires_at": store.FormatTime(expires), "version": 1,
		}
	} else {
		response, appErr = scanGoal(tx.QueryRow(ctx, goalSelect+" AND g.id=?", c.MemberID, c.BookID, goalID), c)
		if appErr != nil {
			writeError(w, r, appErr)
			return
		}
	}
	data, err := json.Marshal(response)
	if err != nil || tx.RecordChange(ctx, "goal", goalID, "create") != nil ||
		tx.FinishIdempotency(ctx, scope, status, data, goalID) != nil || tx.Commit() != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, status, response)
}

func (s *Server) getGoal(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireSession(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	gv, appErr := s.loadGoalView(r, c, PathParam(r, "goal_id"))
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	writeJSON(w, http.StatusOK, gv)
}

func (s *Server) updateGoal(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireMutation(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	expected, appErr := requireIfMatch(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	var in struct {
		Name        *string `json:"name,omitempty"`
		TargetMinor *int64  `json:"target_minor,omitempty"`
		CapMinor    *int64  `json:"cap_minor,omitempty"`
		Deadline    *string `json:"deadline,omitempty"`
		Priority    *int    `json:"priority,omitempty"`
		State       *string `json:"state,omitempty"`
	}
	if _, appErr := readBodyInto(r, &in); appErr != nil {
		writeError(w, r, appErr)
		return
	}
	if in.Name == nil && in.TargetMinor == nil && in.CapMinor == nil &&
		in.Deadline == nil && in.Priority == nil && in.State == nil {
		writeError(w, r, domain.ErrValidation("至少提供一项").
			WithField("", "EMPTY_PUT", "PUT 须提交完整替换值"))
		return
	}

	tx, txErr := s.DB.BeginEntryTx(r.Context(), c.BookID, sess.UserID)
	if txErr != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "开启事务失败"))
		return
	}
	defer tx.Rollback()

	goalID := PathParam(r, "goal_id")
	var version, target int64
	var state string
	var approval sql.NullString
	if err := tx.QueryRow(r.Context(),
		`SELECT g.version,g.state,g.target_minor,ap.status FROM goals g
		 LEFT JOIN approvals ap ON ap.book_id=g.book_id AND ap.kind='goal' AND ap.subject_id=g.id
		 WHERE g.book_id=? AND g.id=? FOR UPDATE OF g`,
		c.BookID, goalID).Scan(&version, &state, &target, &approval); err != nil {
		writeError(w, r, domain.ErrNotVisible("目标不存在"))
		return
	}
	if version != expected {
		writeError(w, r, domain.ErrVersionConflict("目标已被更新，请核对后重试", version))
		return
	}

	if state == "pending" || (approval.Valid && approval.String != "approved") {
		writeError(w, r, invalid("共同承诺未获批准，不可直接修改或重新开启"))
		return
	}
	if approval.Valid && in.TargetMinor != nil && *in.TargetMinor != target {
		writeError(w, r, invalid("请另建共同目标，不能单方面更改双方已确认的目标金额"))
		return
	}
	if in.Name != nil {
		if _, err := tx.Exec(r.Context(),
			`UPDATE goals SET name = ? WHERE book_id = ? AND id = ?`,
			*in.Name, c.BookID, goalID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "更新名称失败"))
			return
		}
	}
	if in.TargetMinor != nil {
		if _, err := tx.Exec(r.Context(),
			`UPDATE goals SET target_minor = ? WHERE book_id = ? AND id = ?`,
			*in.TargetMinor, c.BookID, goalID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "更新目标额失败"))
			return
		}
	}
	if in.CapMinor != nil {
		if _, err := tx.Exec(r.Context(),
			`UPDATE goals SET cap_minor = ? WHERE book_id = ? AND id = ?`,
			*in.CapMinor, c.BookID, goalID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "更新上限失败"))
			return
		}
	}
	if in.Deadline != nil {
		var d any
		if *in.Deadline != "" {
			t, err := store.ParseDate(*in.Deadline)
			if err != nil {
				writeError(w, r, domain.ErrValidation("deadline 须为 YYYY-MM-DD").
					WithField("/deadline", "FORMAT", "日期格式错误"))
				return
			}
			d = t
		}
		if _, err := tx.Exec(r.Context(),
			`UPDATE goals SET deadline = ? WHERE book_id = ? AND id = ?`,
			d, c.BookID, goalID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "更新期限失败"))
			return
		}
	}
	if in.Priority != nil {
		if _, err := tx.Exec(r.Context(),
			`UPDATE goals SET priority = ? WHERE book_id = ? AND id = ?`,
			*in.Priority, c.BookID, goalID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "更新优先级失败"))
			return
		}
	}
	if in.State != nil {
		switch *in.State {
		case "active", "paused", "reached", "using", "archived":
		default:
			writeError(w, r, domain.ErrValidation("state 取值不合法").
				WithField("/state", "ENUM", "state 须为契约列出的取值"))
			return
		}
		// 归档前处理余额
		if *in.State == "archived" {
			var reserved int64
			if err := tx.QueryRow(r.Context(),
				`SELECT `+goalReservedSQL+`
				   FROM goal_events WHERE book_id = ? AND goal_id = ?`,
				c.BookID, goalID).Scan(&reserved); err != nil {
				writeError(w, r, domain.NewError(domain.CodeTemporary, "检查余额失败"))
				return
			}
			if reserved != 0 {
				writeError(w, r, domain.ErrValidation("归档前须先处理目标余额").
					WithLimit("/state", "BALANCE", "仍有未处理预留", reserved))
				return
			}
		}
		if _, err := tx.Exec(r.Context(),
			`UPDATE goals SET state = ? WHERE book_id = ? AND id = ?`,
			*in.State, c.BookID, goalID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "更新状态失败"))
			return
		}
	}
	if _, err := tx.Exec(r.Context(),
		`UPDATE goals SET version = version + 1 WHERE book_id = ? AND id = ?`,
		c.BookID, goalID); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "更新版本失败"))
		return
	}
	if tx.RecordChange(r.Context(), "goal", goalID, "update") != nil || tx.Commit() != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "提交失败"))
		return
	}
	gv, appErr := s.loadGoalView(r, c, goalID)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	writeJSON(w, http.StatusOK, gv)
}

func (s *Server) listGoalEvents(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireSession(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	limit, appErr := parseLimit(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	goalID := PathParam(r, "goal_id")
	digest := hashFilter("goal-events:" + goalID + ":" + c.MemberID)
	query := `SELECT id, member_id, type, delta_minor, source_ref, account_id, created_at
		  FROM goal_events WHERE book_id=? AND goal_id=?`
	args := []any{c.BookID, goalID}
	if cursor := r.URL.Query().Get("cursor"); cursor != "" {
		last, issue := decodeCursor(cursor, c.BookID, digest)
		if issue != nil {
			writeError(w, r, issue)
			return
		}
		// 直接使用数据库内的时间戳，避免时间格式化后丢失微秒精度。
		query += ` AND (created_at,id) < (SELECT created_at,id FROM goal_events
			WHERE book_id=? AND goal_id=? AND id=?)`
		args = append(args, c.BookID, goalID, last)
	}
	query += " ORDER BY created_at DESC, id DESC LIMIT ?"
	rows, err := s.DB.QueryContext(r.Context(), s.DB.Rebind(query), append(args, limit+1)...)
	if err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "读取目标事件失败"))
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, evType string
		var memberID, sourceRef, accountID sql.NullString
		var delta int64
		var createdAt time.Time
		if err := rows.Scan(&id, &memberID, &evType, &delta, &sourceRef,
			&accountID, &createdAt); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "读取目标事件失败"))
			return
		}
		m := map[string]any{
			"id": id, "goal_id": goalID, "type": evType,
			"delta_minor": delta, "created_at": store.FormatTime(createdAt),
		}
		if memberID.Valid {
			m["member_id"] = memberID.String
			m["is_mine"] = memberID.String == c.MemberID
		}
		// 共同视图隐去私账账户、真实转账和私人来源引用
		if !c.IsPair() {
			if accountID.Valid {
				m["account_id"] = accountID.String
			}
			if sourceRef.Valid {
				m["source_ref"] = sourceRef.String
			}
		}
		items = append(items, m)
	}
	if rows.Err() != nil {
		writeError(w, r, unavailable())
		return
	}
	out := map[string]any{"items": items}
	if len(items) > limit {
		out["items"] = items[:limit]
		out["next_cursor"] = encodeCursor(c.BookID, digest, items[limit-1]["id"].(string))
	}
	writeJSON(w, http.StatusOK, out)
}

// recordGoalEvent 存入、释放、转移或声明贡献。
//
// 契约：reserve 需本人账户或既有转账。move 须目标 ID 与对端版本。
// 共同本仅本人可公布自己的贡献。异常 422 RESERVE_SHORT。
func (s *Server) recordGoalEvent(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireMutation(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	expected, appErr := requireIfMatch(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	var in struct {
		Type                 string              `json:"type"`
		AmountMinor          int64               `json:"amount_minor"`
		OccurredAt           string              `json:"occurred_at"`
		AccountID            string              `json:"account_id,omitempty"`
		TransferID           string              `json:"transfer_id,omitempty"`
		TargetGoalID         string              `json:"target_goal_id,omitempty"`
		TargetVersion        int64               `json:"target_version,omitempty"`
		PrivateReservationID string              `json:"private_reservation_id,omitempty"`
		RefundID             string              `json:"refund_id,omitempty"`
		Cooling              *service.PlannerRef `json:"cooling,omitempty"`
		ExpectedFree         *int64              `json:"expected_free_minor,omitempty"`
	}
	raw, appErr := readBodyInto(r, &in)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	if in.Cooling != nil && (c.IsPair() || in.Type != "reserve" || in.AccountID == "" || in.TransferID != "" || in.ExpectedFree == nil) {
		writeError(w, r, invalid("请核对个人资金账户和自由余额"))
		return
	}
	switch in.Type {
	case "reserve", "release", "move", "restore", "declare":
	default:
		writeError(w, r, domain.ErrValidation("type 取值不合法").
			WithField("/type", "ENUM", "type 须为 reserve、release、move、restore 或 declare"))
		return
	}
	if err := domain.ValidatePositiveAmount(in.AmountMinor); err != nil {
		writeError(w, r, domain.ErrValidation("金额必须为正整数分").
			WithField("/amount_minor", "POSITIVE", "金额必须为正"))
		return
	}
	// reserve 需本人账户或既有转账
	if in.Type == "reserve" && in.AccountID == "" && in.TransferID == "" {
		writeError(w, r, domain.ErrValidation("预留须指定本人账户或既有转账").
			WithField("/account_id", "REQUIRED", "account_id 与 transfer_id 必传其一"))
		return
	}
	// move 须目标 ID 与对端版本
	if in.Type == "move" && (in.TargetGoalID == "" || in.TargetVersion <= 0) {
		writeError(w, r, domain.ErrValidation("转移须指定目标与对端版本").
			WithField("/target_goal_id", "REQUIRED", "target_goal_id 与 target_version 必填"))
		return
	}

	tx, scope := s.beginVersionedChange(w, r, sess, c, raw)
	if tx == nil {
		return
	}
	defer tx.Rollback()

	goalID := PathParam(r, "goal_id")
	var version, target int64
	var state, mode string
	if err := tx.QueryRow(r.Context(),
		`SELECT version,state,mode,target_minor FROM goals WHERE book_id = ? AND id = ? FOR UPDATE`,
		c.BookID, goalID).Scan(&version, &state, &mode, &target); err != nil {
		writeError(w, r, domain.ErrNotVisible("目标不存在"))
		return
	}
	if version != expected {
		writeError(w, r, domain.ErrVersionConflict("目标已被更新，请核对后重试", version))
		return
	}
	if state == "pending" || state == "archived" || state == "reached" {
		writeError(w, r, domain.ErrValidation("目标尚未获批、已达成或已归档").
			WithField("", "STATE", "目标状态不可预留"))
		return
	}
	if c.IsPair() {
		if in.Type != "declare" && in.Type != "release" {
			writeError(w, r, invalid("共同目标只能声明或取回本人贡献"))
			return
		}
		if in.AccountID != "" || in.TransferID != "" {
			writeError(w, r, invalid("共同目标不接受个人账户或转账引用"))
			return
		}
	} else if in.Type == "declare" {
		writeError(w, r, invalid("个人目标请从已有账户预留，不能直接声明贡献"))
		return
	}
	if in.Type == "release" {
		var mine int64
		// 共同本按本人声明核对，个人本还要按预留来源分开，不能跨账户取回。
		if err := tx.QueryRow(r.Context(), `SELECT `+goalReservedSQL+` FROM goal_events
			WHERE book_id=? AND goal_id=? AND member_id=? AND COALESCE(account_id,'')=?`,
			c.BookID, goalID, c.MemberID, in.AccountID).Scan(&mine); err != nil {
			writeError(w, r, unavailable())
			return
		}
		if mine < in.AmountMinor {
			writeError(w, r, invalid("取回金额超过本人在此目标的可用预留"))
			return
		}
	}

	// 预留：校验账户自由余额（验收 T10）
	if in.Cooling != nil {
		var saved int64
		if err := tx.QueryRow(r.Context(), `SELECT `+goalReservedSQL+` FROM goal_events WHERE book_id=? AND goal_id=?`, c.BookID, goalID).Scan(&saved); err != nil {
			writeError(w, r, unavailable())
			return
		}
		if state != "active" || mode == "spending" || target-saved < in.AmountMinor {
			writeError(w, r, invalid("请选进行中的存钱目标，金额不可超过还差的部分"))
			return
		}
	}
	if in.Type == "reserve" && in.AccountID != "" {
		var balance sql.NullInt64
		if err := tx.QueryRow(r.Context(),
			`SELECT a.baseline_minor + COALESCE(t.delta_minor,0) FROM accounts a
			  LEFT JOIN account_totals t ON t.book_id=a.book_id AND t.account_id=a.id
			  WHERE a.book_id=? AND a.id=? AND a.class='ordinary' AND a.archived_at IS NULL
			  FOR UPDATE OF a`, c.BookID, in.AccountID).Scan(&balance); err != nil {
			writeError(w, r, domain.ErrNotVisible("账户不存在"))
			return
		}
		if !balance.Valid {
			writeError(w, r, invalid("请先补录账户余额"))
			return
		}
		var reserved int64
		if err := tx.QueryRow(r.Context(),
			`SELECT COALESCE(SUM(reserved_minor), 0) FROM reservations
			  WHERE book_id = ? AND account_id = ?`,
			c.BookID, in.AccountID).Scan(&reserved); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "计算预留失败"))
			return
		}
		free := balance.Int64 - reserved
		if in.ExpectedFree != nil && *in.ExpectedFree != free {
			writeError(w, r, domain.ErrVersionConflict("账户自由余额有变化，请刷新后重新核对", version))
			return
		}
		if in.AmountMinor > free {
			writeError(w, r, domain.NewError(domain.CodeReserveShort,
				"账户自由余额不足").
				WithLimit("/amount_minor", "RESERVE_SHORT", "超过可用自由余额", free))
			return
		}
	}

	// 转移：校验对端版本
	if in.Type == "move" {
		var targetVersion int64
		if err := tx.QueryRow(r.Context(),
			`SELECT version FROM goals WHERE book_id = ? AND id = ? FOR UPDATE`,
			c.BookID, in.TargetGoalID).Scan(&targetVersion); err != nil {
			writeError(w, r, domain.ErrNotVisible("目标目标不存在"))
			return
		}
		if targetVersion != in.TargetVersion {
			writeError(w, r, domain.ErrVersionConflict("对端目标已变化，请核对后重试", targetVersion))
			return
		}
	}

	eventID := store.NewID("gev")
	delta := in.AmountMinor
	if in.Type == "release" {
		delta = -in.AmountMinor
	}
	if _, err := tx.Exec(r.Context(),
		`INSERT INTO goal_events (id, book_id, goal_id, member_id, type, delta_minor,
		                          source_ref, account_id, created_at, created_by)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		eventID, c.BookID, goalID, c.MemberID, in.Type, delta,
		nullStr(in.TransferID), nullStr(in.AccountID), store.Now(), sess.UserID); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "记录目标事件失败"))
		return
	}
	if !c.IsPair() && (in.Type == "reserve" || in.Type == "release") && in.AccountID != "" {
		if _, err := tx.Exec(r.Context(),
			`INSERT INTO reservations (id, book_id, owner_id, account_id, goal_id,
			                           reserved_minor, event_id, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			store.NewID("rsv"), c.BookID, sess.UserID, in.AccountID, goalID,
			delta, eventID, store.Now()); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "写预留明细失败"))
			return
		}
	}
	if in.Type == "move" {
		if _, err := tx.Exec(r.Context(),
			`INSERT INTO goal_events (id, book_id, goal_id, member_id, type, delta_minor,
			                          created_at, created_by)
			 VALUES (?, ?, ?, ?, 'reserve', ?, ?, ?)`,
			store.NewID("gev"), c.BookID, in.TargetGoalID, c.MemberID,
			in.AmountMinor, store.Now(), sess.UserID); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "写对端目标事件失败"))
			return
		}
	}
	if _, err := tx.Exec(r.Context(),
		`UPDATE goals SET version = version + 1 WHERE book_id = ? AND id = ?`,
		c.BookID, goalID); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "更新目标版本失败"))
		return
	}
	if err := tx.WriteAudit(r.Context(), "goal.event", goalID, "ok",
		map[string]any{"type": in.Type, "amount_minor": in.AmountMinor}); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "写审计失败"))
		return
	}
	if in.Cooling != nil {
		if issue := linkPlannerGoal(r.Context(), tx, c, *in.Cooling, goalID, eventID, "", in.AmountMinor); issue != nil {
			writeError(w, r, issue)
			return
		}
	}
	response := map[string]any{
		"id": eventID, "goal_id": goalID, "member_id": c.MemberID,
		"type": in.Type, "delta_minor": delta,
		"created_at": store.FormatTime(store.Now()),
	}
	data, err := json.Marshal(response)
	if err != nil || tx.RecordChange(r.Context(), "goal", goalID, "event") != nil ||
		tx.FinishIdempotency(r.Context(), scope, http.StatusCreated, data, eventID) != nil || tx.Commit() != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "提交失败"))
		return
	}
	writeJSON(w, http.StatusCreated, response)
}

func (s *Server) listAllocations(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireSession(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	limit, appErr := parseLimit(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	goalID := PathParam(r, "goal_id")
	rows, err := s.DB.QueryContext(r.Context(), s.DB.Rebind(
		`SELECT a.id, a.revision_id, a.amount_minor, a.version, rv.entry_id, rv.occurred_at
		   FROM allocations a
		   JOIN entry_revisions rv ON rv.id = a.revision_id
		  WHERE a.book_id = ? AND a.goal_id = ?
		  ORDER BY rv.occurred_at DESC LIMIT ?`),
		c.BookID, goalID, limit+1)
	if err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "读取专项消费失败"))
		return
	}
	defer rows.Close()
	items := []map[string]any{}
	for rows.Next() {
		var id, revID, entryID string
		var amount, version int64
		var occurredAt time.Time
		if err := rows.Scan(&id, &revID, &amount, &version, &entryID, &occurredAt); err != nil {
			writeError(w, r, domain.NewError(domain.CodeTemporary, "读取专项消费失败"))
			return
		}
		items = append(items, map[string]any{
			"id": id, "goal_id": goalID, "entry_id": entryID,
			"revision_id": revID, "amount_minor": amount,
			"occurred_at": store.FormatTime(occurredAt), "version": version,
		})
	}
	out := map[string]any{"items": items}
	if len(items) > limit {
		out["items"] = items[:limit]
	}
	writeJSON(w, http.StatusOK, out)
}

// allocateEntry 关联已有消费并动用预留。
//
// 契约：跨目标累计分配不超该笔净额。只释放本人确认的预留，退款恢复另确认。
// 异常 422 RESERVE_SHORT、422 ALLOCATION_EXCEEDED。
func (s *Server) allocateEntry(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireMutation(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	expected, appErr := requireIfMatch(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	var in struct {
		EntryID     string `json:"entry_id"`
		AmountMinor int64  `json:"amount_minor"`
	}
	if _, appErr := readBodyInto(r, &in); appErr != nil {
		writeError(w, r, appErr)
		return
	}
	if in.EntryID == "" {
		writeError(w, r, domain.ErrValidation("entry_id 必填").
			WithField("/entry_id", "REQUIRED", "须指定关联流水"))
		return
	}
	if err := domain.ValidatePositiveAmount(in.AmountMinor); err != nil {
		writeError(w, r, domain.ErrValidation("分配金额必须为正").
			WithField("/amount_minor", "POSITIVE", "金额必须为正"))
		return
	}

	tx, txErr := s.DB.BeginLedgerTx(r.Context(), c.BookID, sess.UserID)
	if txErr != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "开启事务失败"))
		return
	}
	defer tx.Rollback()

	goalID := PathParam(r, "goal_id")
	var version int64
	var goalState string
	if err := tx.QueryRow(r.Context(),
		`SELECT version,state FROM goals WHERE book_id = ? AND id = ? FOR UPDATE`,
		c.BookID, goalID).Scan(&version, &goalState); err != nil {
		writeError(w, r, domain.ErrNotVisible("目标不存在"))
		return
	}
	if version != expected {
		writeError(w, r, domain.ErrVersionConflict("目标已被更新，请核对后重试", version))
		return
	}

	if goalState == "pending" || goalState == "archived" {
		writeError(w, r, invalid("待确认或归档目标不可分配流水"))
		return
	}
	// 读流水净额与当前版本
	var revID string
	var amount int64
	var entryStatus string
	if err := tx.QueryRow(r.Context(),
		`SELECT rv.id, rv.amount_minor, e.status
		   FROM entries e
		   JOIN entry_revisions rv ON rv.entry_id = e.id AND rv.book_id = e.book_id
		                          AND rv.revision = e.current_version
		  WHERE e.book_id = ? AND e.id = ? FOR UPDATE`,
		c.BookID, in.EntryID).Scan(&revID, &amount, &entryStatus); err != nil {
		writeError(w, r, domain.ErrNotVisible("流水不存在"))
		return
	}
	if entryStatus != "posted" {
		writeError(w, r, domain.ErrValidation("只能关联已入账流水").
			WithField("/entry_id", "NOT_POSTED", "流水状态不可关联"))
		return
	}

	// 跨目标累计分配不超该笔净额
	var allocated int64
	if err := tx.QueryRow(r.Context(),
		`SELECT COALESCE(SUM(a.amount_minor), 0) FROM allocations a
		  WHERE a.book_id = ? AND a.revision_id = ?`, c.BookID, revID).Scan(&allocated); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "计算已分配金额失败"))
		return
	}
	remaining := amount - allocated
	if in.AmountMinor > remaining {
		writeError(w, r, domain.NewError(domain.CodeAllocationExceeded,
			"分配金额超过该笔净额").
			WithLimit("/amount_minor", "ALLOCATION_EXCEEDED", "超过可分配净额", remaining))
		return
	}

	// 只释放本人确认的预留
	var reserved int64
	if err := tx.QueryRow(r.Context(),
		`SELECT `+goalReservedSQL+`
		   FROM goal_events WHERE book_id = ? AND goal_id = ?`,
		c.BookID, goalID).Scan(&reserved); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "计算预留失败"))
		return
	}
	var spent int64
	if err := tx.QueryRow(r.Context(),
		`SELECT COALESCE(SUM(a.amount_minor), 0) FROM allocations a
		  WHERE a.book_id = ? AND a.goal_id = ?`, c.BookID, goalID).Scan(&spent); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "计算已花失败"))
		return
	}
	available := reserved - spent
	if in.AmountMinor > available {
		writeError(w, r, domain.NewError(domain.CodeReserveShort,
			"目标预留不足").
			WithLimit("/amount_minor", "RESERVE_SHORT", "超过可用预留", available))
		return
	}

	allocID := store.NewID("alc")
	if _, err := tx.Exec(r.Context(),
		`INSERT INTO allocations (id, book_id, goal_id, revision_id, amount_minor,
		                          version, created_at)
		 VALUES (?, ?, ?, ?, ?, 1, ?)`,
		allocID, c.BookID, goalID, revID, in.AmountMinor, store.Now()); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "创建分配失败"))
		return
	}
	if _, err := tx.Exec(r.Context(),
		`UPDATE goals SET version = version + 1 WHERE book_id = ? AND id = ?`,
		c.BookID, goalID); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "更新目标版本失败"))
		return
	}
	if err := tx.Commit(); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "提交失败"))
		return
	}
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": allocID, "goal_id": goalID, "entry_id": in.EntryID,
		"revision_id": revID, "amount_minor": in.AmountMinor, "version": 1,
	})
}

func (s *Server) removeAllocation(w http.ResponseWriter, r *http.Request) {
	sess, appErr := s.requireMutation(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	c, appErr := s.requireBook(r, sess)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	expected, appErr := requireIfMatch(r)
	if appErr != nil {
		writeError(w, r, appErr)
		return
	}
	tx, txErr := s.DB.BeginLedgerTx(r.Context(), c.BookID, sess.UserID)
	if txErr != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "开启事务失败"))
		return
	}
	defer tx.Rollback()

	goalID := PathParam(r, "goal_id")
	allocID := PathParam(r, "allocation_id")
	var version int64
	if err := tx.QueryRow(r.Context(),
		`SELECT version FROM allocations WHERE book_id = ? AND goal_id = ? AND id = ? FOR UPDATE`,
		c.BookID, goalID, allocID).Scan(&version); err != nil {
		writeError(w, r, domain.ErrNotVisible("分配不存在"))
		return
	}
	if version != expected {
		writeError(w, r, domain.ErrVersionConflict("分配已被更新，请核对后重试", version))
		return
	}
	// 冲回目标影响，保留原消费
	if _, err := tx.Exec(r.Context(),
		`DELETE FROM allocations WHERE book_id = ? AND goal_id = ? AND id = ?`,
		c.BookID, goalID, allocID); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "解除分配失败"))
		return
	}
	if err := tx.Commit(); err != nil {
		writeError(w, r, domain.NewError(domain.CodeTemporary, "提交失败"))
		return
	}
	writeJSON(w, http.StatusOK, ack(allocID, "removed", version))
}
