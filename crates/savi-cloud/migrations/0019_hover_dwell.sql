-- How long a revealed hover label was actually READ, in milliseconds
-- (2026-08-18). Set only for `encounter_context = 'hover_glossed'`.
--
-- Level 2 reads a hover held past savi_core::review::HOVER_LAPSE_MIN_DWELL_MS
-- as a partial "Again" instead of as reinforcement. NULL means no qualifying
-- dwell is claimed, and that is deliberately three cases at once: every row
-- written before this column existed, clients too old to measure it, and
-- reveals the user mined from (collection, not failed recall). All three keep
-- their original scheduling treatment, so adding this changes the meaning of
-- exactly zero existing history.
--
-- Nullable with no default and no backfill: a 0 here would be a measurement
-- claim we never made.
ALTER TABLE token_encounters
    ADD COLUMN IF NOT EXISTS hover_dwell_ms BIGINT;
