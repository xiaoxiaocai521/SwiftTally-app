-- 删除规划只解除来源，不撤回已确认的存入或双方承诺。
CREATE TABLE planner_goals (
    book_id TEXT NOT NULL,
    item_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    event_id TEXT REFERENCES goal_events(id) ON DELETE CASCADE,
    PRIMARY KEY (book_id, item_id),
    FOREIGN KEY (book_id, item_id) REFERENCES planner_items(book_id, id) ON DELETE CASCADE,
    FOREIGN KEY (book_id, goal_id) REFERENCES goals(book_id, id) ON DELETE CASCADE
);
CREATE INDEX planner_goals_by_goal ON planner_goals(book_id, goal_id);
