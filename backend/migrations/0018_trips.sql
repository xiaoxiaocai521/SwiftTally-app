-- 旅行是基于原流水的视图，不写预算、结算或账本序号。
CREATE TABLE trips (
    book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    title TEXT NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 48),
    start_day DATE NOT NULL,
    end_day DATE NOT NULL CHECK (end_day >= start_day),
    budget_minor BIGINT NOT NULL CHECK (budget_minor BETWEEN 0 AND 999999999999),
    itinerary JSONB NOT NULL CHECK (jsonb_typeof(itinerary)='array' AND jsonb_array_length(itinerary)<=64),
    version BIGINT NOT NULL DEFAULT 1 CHECK (version>0),
    PRIMARY KEY (book_id,id)
);

-- 同一原单在本账本只能关联一趟旅行。删除旅行或解绑绝不会反向删除流水。
CREATE TABLE trip_entries (
    book_id TEXT NOT NULL,
    trip_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    PRIMARY KEY (book_id,entry_id),
    FOREIGN KEY (book_id,trip_id) REFERENCES trips(book_id,id) ON DELETE CASCADE,
    FOREIGN KEY (book_id,entry_id) REFERENCES entries(book_id,id) ON DELETE CASCADE
);
CREATE INDEX trip_entries_by_trip ON trip_entries(book_id,trip_id);

-- 仅持久化重编码的缩略图；不存原图、文件名、定位信息或私人附件引用。
-- bytea 与旅行同事务增删，进入相同的数据库备份快照。
CREATE TABLE trip_photos (
    book_id TEXT NOT NULL,
    trip_id TEXT NOT NULL,
    id TEXT NOT NULL,
    jpeg BYTEA NOT NULL CHECK (octet_length(jpeg) BETWEEN 1 AND 262144),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (book_id,trip_id,id),
    FOREIGN KEY (book_id,trip_id) REFERENCES trips(book_id,id) ON DELETE CASCADE
);
