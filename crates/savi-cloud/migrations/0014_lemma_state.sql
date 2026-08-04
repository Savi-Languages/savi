-- SV-26: the materialised Level-2 projection.
--
-- A CACHE, never a source of truth. Both tables are derivable from the event
-- log, safe to TRUNCATE, and lose nothing but speed when dropped; if they ever
-- disagree with the log, the log wins (hard constraint #3 — Level 2 is
-- computed, never synced).
--
-- What it buys: the in-memory cache already stops repeated reads re-folding
-- within a process, and the delta fold already stops a write replaying history.
-- This is the part that survives a process — a Cloud Run cold start, deploy, or
-- scale-to-zero empties memory, and without these tables the next read pays a
-- full replay of the user's history.

-- One row per lemma, holding that lemma's COMPLETE folded state. Every field of
-- the projection is per-lemma (cards by (lemma, direction), surface_case and
-- encountered_as by lemma, review_day_words by (day, lemma), the vocab
-- aggregates by lemma) — so nothing here is deck-level, and the name is literal.
--
-- The collection-valued parts are JSONB rather than child tables: they are read
-- and written whole, always for one lemma at a time, and never queried inside.
-- Splitting them would buy joins nobody makes.
CREATE TABLE IF NOT EXISTS lemma_state (
    user_id        TEXT   NOT NULL,
    lang           TEXT   NOT NULL,
    lemma          TEXT   NOT NULL,
    -- direction -> LemmaCards (senses, per-sense exposure, labels).
    cards          JSONB  NOT NULL DEFAULT '{}'::jsonb,
    -- The ES proper-noun heuristic's counters.
    surface_upper  BIGINT NOT NULL DEFAULT 0,
    surface_total  BIGINT NOT NULL DEFAULT 0,
    -- Distinct forms met, most recent first — what a review card prompts with.
    encountered_as JSONB  NOT NULL DEFAULT '[]'::jsonb,
    -- UTC day numbers this lemma was graded on (throughput).
    review_days    JSONB  NOT NULL DEFAULT '[]'::jsonb,
    -- The vocab accumulators every bucket is derived from.
    agg            JSONB  NOT NULL DEFAULT '{}'::jsonb,
    PRIMARY KEY (user_id, lang, lemma)
);

-- The read shape is "this user+language's whole projection" on a cold start,
-- and "these ~10 lemmas" for a gloss line. The primary key serves both (it is a
-- prefix match either way), so no second index is warranted yet.

-- One row per user+language: how far the log has been folded, plus the two
-- numbers the delta guards compare against.
--
-- Deliberately NOT on lemma_state: the watermark is the only part of the
-- projection that is not per-lemma, and duplicating it onto every lemma row
-- would make advancing it a full-table write.
CREATE TABLE IF NOT EXISTS lemma_state_cursor (
    user_id            TEXT   NOT NULL,
    lang               TEXT   NOT NULL,
    -- Highest event seq folded in.
    folded_through_seq BIGINT NOT NULL,
    -- Events folded in. Cross-checked against the store's total to catch a row
    -- the seq scan could never see: seq comes from nextval at INSERT time, but
    -- a lower-seq transaction can COMMIT after a higher one, and gap detection
    -- can't help because events_seq is global across users.
    folded_rows        BIGINT NOT NULL,
    -- Latest occurred_at_ms folded in. A batch containing anything earlier
    -- breaks the delta fold's precondition (FSRS is path-dependent) and forces
    -- a rebuild.
    max_occurred_at_ms BIGINT NOT NULL,
    -- Bumped when any INPUT to the fold changes meaning: the analyzer or its
    -- lemmatization table, DepthWeights, the FSRS weights,
    -- MATURE_STABILITY_DAYS, the stopword list. Rows stamped with an older
    -- version are ignored and re-folded.
    --
    -- This is the price of materialising Level 2. Today a projection change
    -- re-derives for free (un-stopwording nine words in v0.16.0 fixed every
    -- affected lemma with no migration); a stored fold would silently keep the
    -- old answer instead. The version turns "silently stale" into "rebuilt".
    projection_version INTEGER NOT NULL,
    updated_at_ms      BIGINT NOT NULL,
    PRIMARY KEY (user_id, lang)
);
