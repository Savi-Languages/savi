-- SV-26: persist WHEN a lemma entered its bucket, so gains stop needing the log.
--
-- `GET /v2/words/{lang}/distribution` answered "words gained in the last
-- 1/7/30/90 days" by replaying the FULL event history at each of four past
-- cutoffs and diffing bucket maps. Current state cannot answer a question about
-- the past, so that path fetched the user's entire log on every request —
-- 41,333 events, 22.8s, uncached, twice per Words tab open.
--
-- A bucket transition is knowable only during the replay that produces it. Fold
-- it once, store the instant, and every window becomes a comparison.
--
-- Three nullable columns on the existing `lemma_state`:
--
--   bucket_since_ms   when `vocab::classify` last changed its answer for this
--                     lemma — the vocab half of the bucket rule.
--   mature_since_ms   when the lemma became comprehension-mature, if it is now.
--   de_matured_at_ms  when it STOPPED being mature, if it was and no longer is.
--
-- The last two are mutually exclusive (a lemma is in at most one state) and
-- both NULL until it first matures. Two columns rather than a value + flag so
-- the state is readable straight off the row, with no third column to keep
-- consistent.
--
-- NULLABLE, because they genuinely are: a lemma that has never matured has no
-- maturity edge, and that is not a missing value.
--
-- IDEMPOTENT (`IF NOT EXISTS`), like every migration here: `migrate()` runs
-- them on every startup and only skips what the `schema_migrations` ledger has
-- already seen — a file that is destructive on a re-run wipes the cache on
-- every deploy, which is what an early 0015 did.
--
-- No backfill. These are derived values, not facts: rows written before this
-- migration have no answer to backfill FROM. `PROJECTION_VERSION` moves to 3
-- instead, so every stale cursor fails its version check and the projection is
-- re-folded from the event log — which remains, as ever, the source of truth.
ALTER TABLE lemma_state
    ADD COLUMN IF NOT EXISTS bucket_since_ms  BIGINT,
    ADD COLUMN IF NOT EXISTS mature_since_ms  BIGINT,
    ADD COLUMN IF NOT EXISTS de_matured_at_ms BIGINT;
