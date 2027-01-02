-- 私人回访绑定原流水版本。更正后重新核对；不改流水、余额、预算或账本变更序号。
CREATE TABLE purchase_reviews (
    book_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    entry_version BIGINT NOT NULL,
    rating TEXT NOT NULL CHECK (rating IN ('worth','neutral','regret','skip')),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (book_id, entry_id, entry_version),
    FOREIGN KEY (book_id, entry_id, entry_version)
        REFERENCES entry_revisions(book_id, entry_id, revision) ON DELETE CASCADE
);
