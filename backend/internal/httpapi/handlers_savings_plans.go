package httpapi

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
)

// 手动试算只保留采用的结果，不上传收入、生活费等试算输入。
// 模式、已存和每期金额允许 0，但缺失、null 不等同于 0。
type savingsPlan struct {
	Mode    *int     `json:"mode"`
	Payday  int      `json:"payday"`
	Dates   []string `json:"dates"`
	Amounts []*int64 `json:"amounts_minor"`
	Saved   *int64   `json:"saved_minor"`
	Skipped []string `json:"skipped"`
}

func (p savingsPlan) validate() (int64, *domain.AppError) {
	n := len(p.Dates)
	if p.Mode == nil || *p.Mode < 0 || *p.Mode > 2 || p.Payday < 1 || p.Payday > 31 ||
		p.Saved == nil || *p.Saved < 0 || *p.Saved > domain.MaxPlanAmount ||
		n == 0 || n > 600 || n != len(p.Amounts) || p.Skipped == nil || len(p.Skipped) > n {
		return 0, domain.ErrValidation("请检查存钱档位、发薪日、已存金额和期数")
	}
	var total int64
	var previous time.Time
	dates := make(map[string]bool, n)
	for i, day := range p.Dates {
		date, err := time.Parse(time.DateOnly, day)
		if err != nil || date.Year() < 1000 || date.Day() != clampDay(date.Year(), date.Month(), p.Payday) ||
			(i > 0 && (date.Year()-previous.Year())*12+int(date.Month()-previous.Month()) != 1) {
			return 0, domain.ErrValidation("计划日期须按月连续，发薪日超过当月天数时使用月末")
		}
		previous = date
		dates[day] = true
		amount := p.Amounts[i]
		if amount == nil || *amount < 0 || *amount > domain.MaxPlanAmount {
			return 0, domain.ErrValidation("计划金额须为非负整数分，且不能超过金额上限")
		}
		total += *amount
	}
	if total == 0 {
		return 0, domain.ErrValidation("计划中至少有一期存入金额应大于零")
	}
	for _, day := range p.Skipped {
		if !dates[day] {
			return 0, domain.ErrValidation("跳过的日期须属于本计划且不能重复")
		}
		delete(dates, day)
	}
	return total, nil
}

func (s *Server) listSavingsPlans(w http.ResponseWriter, r *http.Request) {
	_, c, issue := s.plannerAccess(r, false)
	if issue != nil {
		writeError(w, r, issue)
		return
	}
	rows, err := s.DB.QueryContext(r.Context(), `SELECT data || jsonb_build_object('goal_id',goal_id,'version',version)
		FROM goal_savings_plans WHERE book_id=$1 ORDER BY goal_id`, c.BookID)
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	defer rows.Close()
	items := []json.RawMessage{}
	for rows.Next() {
		var item json.RawMessage
		if err := rows.Scan(&item); err != nil {
			writeError(w, r, unavailable())
			return
		}
		items = append(items, item)
	}
	if rows.Err() != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (s *Server) saveSavingsPlan(w http.ResponseWriter, r *http.Request) {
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
	var plan savingsPlan
	if !decodePlanner(raw, &plan) {
		writeError(w, r, domain.ErrValidation("请检查存钱计划格式"))
		return
	}
	total, issue := plan.validate()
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
	// 与真实预留使用同一个目标行锁。首次保存时计划本身还没有可锁的行。
	id := PathParam(r, "goal_id")
	var target int64
	var active bool
	err := tx.QueryRow(ctx, `SELECT target_minor, state='active' AND mode IN ('saving','combo')
		FROM goals WHERE book_id=? AND id=? FOR UPDATE`, c.BookID, id).Scan(&target, &active)
	if errors.Is(err, sql.ErrNoRows) {
		writeError(w, r, domain.ErrNotVisible("目标不存在"))
		return
	}
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	if !active || target <= 0 {
		writeError(w, r, domain.ErrValidation("只有进行中的存钱目标可以保存计划"))
		return
	}

	payload, _ := json.Marshal(plan)
	var current int64
	var sameSchedule bool
	err = tx.QueryRow(ctx, `SELECT version, (data - 'skipped') = (?::jsonb - 'skipped')
		FROM goal_savings_plans WHERE book_id=? AND goal_id=?`, string(payload), c.BookID, id).Scan(&current, &sameSchedule)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		writeError(w, r, unavailable())
		return
	}
	if expected != current {
		writeError(w, r, domain.ErrVersionConflict("存钱计划已变化，请刷新后重新核对", current))
		return
	}
	// 跳过或恢复单期不重新采纳，保留原来的已存快照，允许显示「待重算」。
	if !sameSchedule {
		var saved int64
		err = tx.QueryRow(ctx, `SELECT `+goalReservedSQL+`
			FROM goal_events WHERE book_id=? AND goal_id=?`, c.BookID, id).Scan(&saved)
		if err != nil {
			writeError(w, r, unavailable())
			return
		}
		if saved != *plan.Saved {
			writeError(w, r, domain.NewError(domain.CodeStalePlan, "目标已存金额已变化，请刷新后重新试算"))
			return
		}
		if total > target-saved {
			writeError(w, r, domain.ErrValidation("计划金额合计超过目标剩余金额"))
			return
		}
	}
	var next int64
	err = tx.QueryRow(ctx, `INSERT INTO goal_savings_plans(book_id,goal_id,data) VALUES (?,?,?::jsonb)
		ON CONFLICT (book_id,goal_id) DO UPDATE SET data=EXCLUDED.data,version=goal_savings_plans.version+1
		RETURNING version`, c.BookID, id, string(payload)).Scan(&next)
	if err != nil {
		writeError(w, r, unavailable())
		return
	}
	// 通知另一台设备刷新账本资料，不推进流水序号，避免重读当月全部流水。
	_, err = tx.Exec(ctx, `UPDATE books SET version=version+1,updated_at=now() WHERE id=?`, c.BookID)
	receipt := map[string]any{"goal_id": id, "version": next}
	response, _ := json.Marshal(receipt)
	if err != nil || tx.WriteAudit(ctx, "goal.savings_plan", id, "ok", nil) != nil ||
		tx.FinishIdempotency(ctx, scope, http.StatusOK, response, id) != nil || tx.Commit() != nil {
		writeError(w, r, unavailable())
		return
	}
	writeJSON(w, http.StatusOK, receipt)
}
