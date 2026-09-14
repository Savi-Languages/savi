-- SV-48: films join the watchlist.
--
-- A movie has no season, so `season_number` becomes nullable and a
-- `media_type` discriminator joins the identity. Everything simulated before
-- this migration was a series, which is exactly what DEFAULT 'tv' backfills.
--
-- The identity becomes a unique INDEX rather than a constraint, and this is
-- the whole point of the migration: NULL never compares equal to NULL in a
-- UNIQUE constraint, so two runs of the same film would BOTH insert instead
-- of the second replacing the first — silently breaking the replace-on-rerun
-- semantics 0010 established. COALESCE(season_number, -1) restores them.

ALTER TABLE show_simulations
  ADD COLUMN IF NOT EXISTS media_type TEXT NOT NULL DEFAULT 'tv';

ALTER TABLE show_simulations
  ALTER COLUMN season_number DROP NOT NULL;

DO $$
BEGIN
  -- 0010's constraint covered (lang, season_number, tmdb_id, user_id,
  -- watch_glossed). It cannot express the COALESCE, so it goes.
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'show_simulations'::regclass
      AND conname = 'show_simulations_identity_key'
  ) THEN
    ALTER TABLE show_simulations DROP CONSTRAINT show_simulations_identity_key;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS show_simulations_identity_idx
  ON show_simulations
     (user_id, lang, tmdb_id, media_type, COALESCE(season_number, -1), watch_glossed);
