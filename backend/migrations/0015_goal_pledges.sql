-- 旧版的单人承诺可能是私密金额，不能从金额推算并公开双方的比例。
ALTER TABLE goal_members ADD COLUMN pledge_percent SMALLINT
    CHECK (pledge_percent BETWEEN 0 AND 100);

-- 旧客户端曾创建 pending 目标但只返回临时审批号。若双方仍在，补一条真实审批；
-- 既不改变旧承诺的公开范围，也不把未填写承诺的普通目标改成五五分。
INSERT INTO approvals (id, book_id, kind, subject_id, subject_version, initiator_id,
                       reviewer_id, summary, expires_at)
SELECT 'apr_' || md5(g.id), g.book_id, 'goal', g.id, g.version, g.created_by,
       min(m.user_id), '请确认共同目标「' || g.name || '」。', now() + interval '7 days'
FROM goals g
JOIN books b ON b.id = g.book_id AND b.kind = 'pair' AND b.state = 'active'
JOIN members m ON m.book_id = g.book_id AND m.user_id <> g.created_by AND m.state = 'active'
WHERE g.state = 'pending'
  AND EXISTS (SELECT 1 FROM members u WHERE u.book_id = g.book_id AND u.state = 'active' AND u.user_id = g.created_by)
  AND NOT EXISTS (SELECT 1 FROM approvals a WHERE a.book_id = g.book_id AND a.kind = 'goal' AND a.subject_id = g.id)
GROUP BY g.id HAVING count(*) = 1;

CREATE UNIQUE INDEX approvals_goal_idx ON approvals (book_id, subject_id) WHERE kind = 'goal';
