-- SV-20: the Anki-style word reviewer.
--
-- 1. token_encounters.gloss — the translation label that was on screen for a
--    glossed/hover-glossed token. Links a target-language word to the
--    known-language sense the user actually saw; the review scheduler keys
--    sense pairs off it. NULL for bare encounters and all prior history.
-- 2. review_events — the third append-only event stream: explicit reviewer
--    ratings (FSRS grades). Same shape rules as the other two streams:
--    client-UUID primary key (idempotent ingest), server seq from the shared
--    sequence, derived scheduling state is NEVER stored (recomputed by
--    savi-core::review on every read).

ALTER TABLE token_encounters ADD COLUMN IF NOT EXISTS gloss TEXT;

CREATE TABLE IF NOT EXISTS review_events (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL,
    seq            BIGINT NOT NULL DEFAULT nextval('events_seq'),
    lang           TEXT NOT NULL,
    lemma          TEXT NOT NULL,
    sense_key      TEXT NOT NULL,
    gloss          TEXT NOT NULL,
    direction      TEXT NOT NULL,
    rating         SMALLINT NOT NULL,
    occurred_at_ms BIGINT NOT NULL,
    created_at_ms  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rev_user_seq ON review_events (user_id, seq);
CREATE INDEX IF NOT EXISTS idx_rev_user_lang ON review_events (user_id, lang, occurred_at_ms);
