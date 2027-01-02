-- 每个个人目标只保留最近一次采用的手动试算。它不是自动任务的候选计划，
-- 也不新增预留和流水。期次与跳过状态作为同一份快照按版本原子更新。
CREATE TABLE goal_savings_plans (
    book_id TEXT NOT NULL,
    goal_id TEXT NOT NULL,
    data JSONB NOT NULL CHECK (jsonb_typeof(data) = 'object'),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    PRIMARY KEY (book_id, goal_id),
    FOREIGN KEY (book_id, goal_id) REFERENCES goals(book_id, id) ON DELETE CASCADE
);
