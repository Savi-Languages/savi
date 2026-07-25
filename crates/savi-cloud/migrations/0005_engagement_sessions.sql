-- SV-21: engaged learning time — the third append-only source stream.
--
-- Neither token_encounters nor learning_actions can express duration: an
-- encounter is an instant, and a stretch of attentive listening that turns up
-- no new vocabulary produces no rows at all.
--
-- All instants are BIGINT epoch milliseconds (UTC), matching the other two
-- tables. Deliberately NOT timestamptz: the server performs no calendar
-- arithmetic — Level 2 folds these into fixed UTC buckets and the CLIENT cuts
-- local days out of them with a real IANA timezone.

CREATE TABLE IF NOT EXISTS engagement_sessions (
    id            TEXT PRIMARY KEY,
    user_id       TEXT NOT NULL,
    -- Shares events_seq with the other two streams so global ingest order is
    -- preserved across all three.
    seq           BIGINT NOT NULL DEFAULT nextval('events_seq'),
    -- 'flashcard' | 'watch' | 'relisten' | 'listen' | 'ambient' — processing
    -- depth. The orthogonal *method* axis lives in `source`.
    kind          TEXT NOT NULL,
    lang          TEXT NOT NULL,
    source        TEXT,
    -- ACCRUED engaged time, not the wall span (started..ended).
    engaged_ms    BIGINT NOT NULL,
    started_at_ms BIGINT NOT NULL,
    ended_at_ms   BIGINT NOT NULL,
    -- The device's UTC offset in MINUTES EAST of UTC at capture time. Stored
    -- because it cannot be backfilled onto append-only history: without it, a
    -- move to another timezone retroactively re-buckets every past day.
    tz_offset_min INTEGER NOT NULL DEFAULT 0,
    created_at_ms BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_eng_user_seq
    ON engagement_sessions (user_id, seq);
-- The stats read is always a window over started_at_ms for one user.
CREATE INDEX IF NOT EXISTS idx_eng_user_started
    ON engagement_sessions (user_id, started_at_ms);
CREATE INDEX IF NOT EXISTS idx_eng_user_lang_started
    ON engagement_sessions (user_id, lang, started_at_ms);
