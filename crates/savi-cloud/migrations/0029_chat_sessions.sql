-- Saved situation-practice scenes (SV-10).
--
-- Metadata only. The transcript itself lives in object storage under
-- `object_key`, because it is a few kilobytes of JSON that grows every turn,
-- is never queried or aggregated, and would otherwise ride along on every
-- listing. The row carries exactly what the resume list needs.
--
-- NOT an event table, and the distinction matters. A live transcript is
-- mutable by nature — it grows as the scene is played — so it is a derived
-- artifact like `show_simulations`, not part of the append-only log. The
-- LEARNING events a scene produces are `token_encounters` written through
-- POST /v2/events/heard, and those remain append-only and immutable.
CREATE TABLE IF NOT EXISTS chat_sessions (
    id             TEXT NOT NULL,
    user_id        TEXT NOT NULL,
    lang           TEXT NOT NULL,
    title          TEXT NOT NULL,
    goal           TEXT NOT NULL,
    -- Comma-joined rather than an array type: a scene plans a dozen lemmas at
    -- most, nothing joins on them, and the resume list only ever shows a count.
    target_lemmas  TEXT NOT NULL DEFAULT '',
    covered_lemmas TEXT NOT NULL DEFAULT '',
    turn_count     INTEGER NOT NULL DEFAULT 0,
    -- succeeded | failed | abandoned | NULL while still in play.
    outcome        TEXT,
    object_key     TEXT NOT NULL,
    started_at_ms  BIGINT NOT NULL,
    ended_at_ms    BIGINT,
    updated_at_ms  BIGINT NOT NULL,
    -- Composite, not `id` alone. Ids are client-generated, so a global key
    -- lets one account squat another's: the upsert's user_id guard would turn
    -- the colliding save into a silent no-op that still answered 200, leaving
    -- the writer with a scene they cannot reopen. Scoping identity to the
    -- owner makes two users' ids simply unrelated.
    PRIMARY KEY (user_id, id)
);

-- The resume list: this user's scenes in this language, newest first.
CREATE INDEX IF NOT EXISTS chat_sessions_user_lang_idx
    ON chat_sessions (user_id, lang, started_at_ms DESC);
