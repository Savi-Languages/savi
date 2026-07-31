-- SV-26: replace lemma_state's JSONB columns with real relational structure.
--
-- 0014 stored `cards`, `encountered_as`, `review_days` and `agg` as JSONB. That
-- put a schema the database cannot check inside columns the database cannot
-- index — every field rename or shape change becomes a silent deserialization
-- failure at read time instead of a migration, and `WHERE` on anything inside
-- them means a JSON path expression rather than a column.
--
-- A separate migration rather than an edit to 0014, because 0014 may already
-- have been applied by a `dev:local --db` run.
--
-- IDEMPOTENT, because `migrate()` re-runs EVERY migration on EVERY startup —
-- there is no applied-migrations table, which is why every file here uses
-- `IF NOT EXISTS`. An earlier draft of this migration opened with
-- `DROP TABLE lemma_state`, which meant every boot, deploy and Cloud Run cold
-- start silently wiped the persisted projection — destroying the whole point of
-- storing it, since the restore would always find nothing.
--
-- So: alter the 0014 table in place rather than replacing it. Rows written
-- under the old JSONB shape keep NULL/default values in the new columns, and
-- are NOT deleted here (a DELETE would re-run every startup too). They are
-- unreachable instead: `PROJECTION_VERSION` moved to 2, so every cursor
-- written under the old shape fails the version check and its rows are
-- replaced wholesale by the next save. That is exactly what the version is for.
ALTER TABLE lemma_state
    DROP COLUMN IF EXISTS cards,
    DROP COLUMN IF EXISTS encountered_as,
    DROP COLUMN IF EXISTS review_days,
    DROP COLUMN IF EXISTS agg;

ALTER TABLE lemma_state
    ADD COLUMN IF NOT EXISTS exposures       BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS first_seen_ms   BIGINT,
    ADD COLUMN IF NOT EXISTS last_seen_ms    BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS latest_known_at BIGINT,
    ADD COLUMN IF NOT EXISTS latest_box_at   BIGINT;


-- The scheduled cards: one row per sense pair, which is the grain FSRS
-- actually schedules at. `label` is NULLable — a sense can be exposed before
-- any label has been seen for it.
CREATE TABLE IF NOT EXISTS lemma_sense_state (
    user_id    TEXT             NOT NULL,
    lang       TEXT             NOT NULL,
    lemma      TEXT             NOT NULL,
    -- 'comprehension' | 'production', matching review_events.direction.
    direction  TEXT             NOT NULL,
    sense_key  TEXT             NOT NULL,
    stability  DOUBLE PRECISION NOT NULL,
    difficulty DOUBLE PRECISION NOT NULL,
    anchor_ms  BIGINT           NOT NULL,
    reviews    INTEGER          NOT NULL DEFAULT 0,
    exposure   BIGINT           NOT NULL DEFAULT 0,
    label      TEXT,
    PRIMARY KEY (user_id, lang, lemma, direction, sense_key)
);

-- Distinct surface forms a lemma was met as — what a review card prompts with,
-- as opposed to the lemma it is scheduled by. `position` preserves the
-- most-recent-first order the fold maintains; ordering by at_ms alone would be
-- ambiguous when two forms share an instant.
CREATE TABLE IF NOT EXISTS lemma_form (
    user_id  TEXT     NOT NULL,
    lang     TEXT     NOT NULL,
    lemma    TEXT     NOT NULL,
    surface  TEXT     NOT NULL,
    position SMALLINT NOT NULL,
    source   TEXT,
    at_ms    BIGINT   NOT NULL,
    PRIMARY KEY (user_id, lang, lemma, surface)
);

-- Distinct UTC days with an exposure. Stored as a SET rather than the count
-- reads want, because folding a new batch forward must know whether a day is
-- already present — a count cannot answer that.
CREATE TABLE IF NOT EXISTS lemma_exposure_day (
    user_id TEXT   NOT NULL,
    lang    TEXT   NOT NULL,
    lemma   TEXT   NOT NULL,
    day     BIGINT NOT NULL,
    PRIMARY KEY (user_id, lang, lemma, day)
);

-- Distinct UTC days a lemma was GRADED on (Deck::review_day_words), for the
-- throughput estimate. Separate from exposure days: one is passive contact,
-- the other deliberate review, and conflating them would inflate measured pace.
CREATE TABLE IF NOT EXISTS lemma_review_day (
    user_id TEXT   NOT NULL,
    lang    TEXT   NOT NULL,
    lemma   TEXT   NOT NULL,
    day     BIGINT NOT NULL,
    PRIMARY KEY (user_id, lang, lemma, day)
);

-- Every read and every write is "this user+language's whole projection", and
-- every primary key above is prefixed by (user_id, lang) — so the PKs already
-- serve both the per-lemma lookup and the bulk load. No extra indexes yet.
