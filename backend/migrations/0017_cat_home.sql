-- 小屋隔离到当前账本，不持有个人账户、流水、金额、目标名或参与者信息。
-- 奖励只读，只在记账、预留事务真正提交后生效。装扮版本与奖励分离。
LOCK TABLE entries, goals, goal_events IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE cat_homes (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 12),
    collar TEXT NOT NULL CHECK (collar IN ('none','bow','bell')),
    mat TEXT NOT NULL CHECK (mat IN ('mint','peach','sky')),
    furniture TEXT NOT NULL CHECK (furniture IN ('plant','lamp','books')),
    version BIGINT NOT NULL CHECK (version > 0)
);

CREATE TABLE cat_fish_days (
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    PRIMARY KEY (book_id, day)
);

-- 按实际录入时间而非消费日期计算，同日补记、批量导入、共同记账不会多发。
INSERT INTO cat_fish_days (book_id, day)
SELECT DISTINCT e.book_id, ledger_day(e.created_at, b.timezone)
FROM entries e JOIN books b ON b.id=e.book_id
WHERE e.status='posted' AND e.kind NOT IN ('adjustment','settlement');

CREATE FUNCTION cat_grant_fish() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' AND OLD.status <> 'pending_review' THEN
        RETURN NEW;
    END IF;
    INSERT INTO cat_fish_days (book_id, day)
    SELECT id, ledger_day(statement_timestamp(), timezone)
    FROM books WHERE id=NEW.book_id
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER cat_fish_after_post AFTER INSERT OR UPDATE OF status ON entries
    FOR EACH ROW WHEN (NEW.status='posted' AND NEW.kind NOT IN ('adjustment','settlement'))
    EXECUTE FUNCTION cat_grant_fish();

CREATE TABLE cat_windows (
    book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE
);

-- 与目标页相同：只有存钱类目标的净预留达到目标额才算完成。承诺不是预留。
-- 窗景只解锁一次，之后取回预留、归档目标也不会收走。
CREATE VIEW cat_reached_goals AS
SELECT g.book_id, g.id
FROM goals g
WHERE g.mode IN ('saving','combo') AND g.state NOT IN ('pending','archived') AND g.target_minor>0
  AND g.target_minor <= (
      SELECT SUM(CASE WHEN ge.type IN ('release','move') THEN -ABS(ge.delta_minor)
                      ELSE ge.delta_minor END)
      FROM goal_events ge WHERE ge.book_id=g.book_id AND ge.goal_id=g.id
  );

INSERT INTO cat_windows (book_id)
SELECT DISTINCT book_id FROM cat_reached_goals;

CREATE FUNCTION cat_unlock_window() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    checked_goal TEXT;
BEGIN
    IF EXISTS (SELECT 1 FROM cat_windows WHERE book_id=NEW.book_id) THEN
        RETURN NEW;
    END IF;
    IF TG_TABLE_NAME='goals' THEN
        checked_goal := NEW.id;
    ELSE
        checked_goal := NEW.goal_id;
    END IF;
    INSERT INTO cat_windows (book_id)
    SELECT book_id FROM cat_reached_goals WHERE book_id=NEW.book_id AND id=checked_goal
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE TRIGGER cat_window_after_save AFTER INSERT ON goal_events
    FOR EACH ROW WHEN (NEW.type NOT IN ('release','move'))
    EXECUTE FUNCTION cat_unlock_window();

CREATE TRIGGER cat_window_after_goal_change AFTER UPDATE OF target_minor, state ON goals
    FOR EACH ROW EXECUTE FUNCTION cat_unlock_window();
