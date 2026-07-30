-- SV-30 follow-up: the seeded-words count. A separate migration (not an
-- amendment of 0008) because 0008 may already have run against the live
-- database — CREATE TABLE IF NOT EXISTS would silently skip a new column.
--
-- seeded_count = corpus lemmas the show INTRODUCES (no prior card at all):
-- the pipeline-entry number shown next to the gain, whose 21d crossings are
-- now counted after a 60-day reviews-only settle period (savi-core
-- simulate::SETTLE_DAYS) — see docs/show-simulation.md.
ALTER TABLE show_simulations
  ADD COLUMN IF NOT EXISTS seeded_count INT NOT NULL DEFAULT 0;
