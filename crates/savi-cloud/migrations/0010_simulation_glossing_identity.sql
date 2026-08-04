-- SV-30 follow-up: glossing joins the simulation's IDENTITY.
--
-- A glossed and an unglossed run of the same season are two different
-- questions, not a re-run of one. The two rates (reviews/day, watch
-- minutes/day) describe the user's schedule — fixed circumstances they can't
-- freely vary — so a new estimate of those supersedes the old one. Glossing
-- is the opposite: a free choice that changes how the learning itself
-- happens, and the whole point of simulating it is to compare the two side
-- by side on the watchlist before deciding how to watch.
--
-- So the replace-on-rerun key gains watch_glossed. A separate migration
-- rather than an edit to 0008: that file may already have run against a live
-- database, where CREATE TABLE IF NOT EXISTS would skip a changed constraint
-- silently. Idempotent, like every migration here — they all re-run on boot.
DO $$
DECLARE
  old_name TEXT;
BEGIN
  -- 0008 created the constraint inline, so its name is server-generated.
  -- Find whichever unique constraint covers exactly the OLD four columns.
  SELECT con.conname INTO old_name
  FROM pg_constraint con
  WHERE con.conrelid = 'show_simulations'::regclass
    AND con.contype = 'u'
    AND (
      SELECT array_agg(att.attname::text ORDER BY att.attname)
      FROM unnest(con.conkey) AS k(attnum)
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid AND att.attnum = k.attnum
    ) = ARRAY['lang', 'season_number', 'tmdb_id', 'user_id']
  LIMIT 1;

  IF old_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE show_simulations DROP CONSTRAINT %I', old_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'show_simulations'::regclass
      AND conname = 'show_simulations_identity_key'
  ) THEN
    -- Any pre-existing rows are all watch_glossed-distinct already (the old
    -- constraint guaranteed one row per season), so this can't conflict.
    ALTER TABLE show_simulations
      ADD CONSTRAINT show_simulations_identity_key
      UNIQUE (user_id, lang, tmdb_id, season_number, watch_glossed);
  END IF;
END $$;
