package httpapi

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/2892862085/SwiftTally-app/backend/internal/domain"
	"github.com/2892862085/SwiftTally-app/backend/internal/service"
	"github.com/2892862085/SwiftTally-app/backend/internal/store"
)

// 被拒绝或过期的提案可以重新发起，旧目标仍保留归档。已确认的预留不能重复领取。
const plannerGoalSQL = `SELECT pg.goal_id FROM planner_goals pg
    LEFT JOIN approvals ap ON ap.book_id=pg.book_id AND ap.kind='goal' AND ap.subject_id=pg.goal_id
    WHERE pg.book_id=p.book_id AND pg.item_id=p.id
      AND (pg.event_id IS NOT NULL OR COALESCE(` + approvalStatusSQL + `,'') NOT IN ('expired','rejected','cancelled'))`

// 在同一账本锁下核对最新版规划，再与目标/预留一起提交；任一步失败整笔回滚。
// eventID 为空只用于双方表态后的心愿提案，非空只用于放弃购买后的个人预留。
func linkPlannerGoal(ctx context.Context, tx *store.Tx, c service.Context, ref service.PlannerRef, goalID, eventID, name string, amount int64) *domain.AppError {
	var current int64
	var kind, existing string
	var data []byte
	var votes int
	var bought bool
	err := tx.QueryRow(ctx, `SELECT p.kind,p.version,p.data,COALESCE((`+plannerGoalSQL+`),''),
        (SELECT count(*) FROM members m WHERE m.book_id=p.book_id AND m.state='active' AND m.user_id=ANY(p.likes)),
        EXISTS (SELECT 1 FROM planner_links l JOIN entries e ON e.book_id=l.book_id AND e.id=l.entry_id
                WHERE l.book_id=p.book_id AND l.item_id=p.id AND e.status<>'voided')
        FROM planner_items p WHERE p.book_id=? AND p.id=? FOR UPDATE OF p`, c.BookID, ref.ID).
		Scan(&kind, &current, &data, &existing, &votes, &bought)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ErrNotVisible("规划不存在或已删除")
	}
	if err != nil {
		return unavailable()
	}
	if current != ref.Version || existing != "" {
		return domain.ErrVersionConflict("规划已变化或已关联目标，请刷新后查看", current)
	}
	if eventID == "" {
		var d datePlan
		if !c.IsPair() || kind != "date" || json.Unmarshal(data, &d) != nil || !d.Wish || d.Done || d.Day != "" || votes != 2 {
			return invalid("请从两人都想去、尚未安排的心愿发起共同存钱罐")
		}
		if strings.TrimSpace(d.Title) != name || (d.Budget > 0 && d.Budget != amount) {
			return invalid("请核对心愿名称和预算后重新发起")
		}
	} else {
		var d coolingItem
		if !c.IsPersonal() || c.Role != service.RoleOwner || kind != "cool" || json.Unmarshal(data, &d) != nil || !d.Dismissed || bought || amount > d.Amount {
			return invalid("只能为已放弃且尚未购买的物品预留，金额不能超过原价")
		}
	}
	if _, err = tx.Exec(ctx, `INSERT INTO planner_goals(book_id,item_id,goal_id,event_id) VALUES(?,?,?,?)
		ON CONFLICT(book_id,item_id) DO UPDATE SET goal_id=EXCLUDED.goal_id,event_id=EXCLUDED.event_id`,
		c.BookID, ref.ID, goalID, nullStr(eventID)); err != nil {
		return unavailable()
	}
	if _, err = tx.Exec(ctx, `UPDATE planner_items SET version=nextval('planner_version_seq') WHERE book_id=? AND id=?`, c.BookID, ref.ID); err != nil {
		return unavailable()
	}
	return nil
}
