-- SV-40: a form may keep more than one example LINE.
--
-- 0015 gave `lemma_form` the primary key (user_id, lang, lemma, surface),
-- which encoded the fold's old retention rule — one slot per distinct surface
-- — into the schema. That rule made rotation impossible for the common case:
-- a word only ever met as `mía` has exactly one candidate sentence, so no
-- amount of per-view rotation can vary what its card shows.
--
-- savi-core now keeps up to MAX_LINES_PER_FORM lines per surface, so several
-- rows can share a surface and the key has to move to what was always the
-- real identity: `position`, the fold's own enumeration index.
--
-- No data change and no DELETE. Existing rows already satisfy the new key —
-- `position` is unique per (user_id, lang, lemma) by construction — and a
-- DELETE would re-run on every boot, since `migrate()` re-applies every
-- migration and there is no applied-migrations table. Rows written under the
-- old retention rule are not wrong, only THIN (one line per form, nothing to
-- rotate); they are replaced wholesale by the next save, because
-- PROJECTION_VERSION moved to 5 and every older cursor now fails its version
-- check. That is exactly what the version is for — see lemma_state.rs.
--
-- Deploy order is safe in both directions. `migrate()` runs before the router
-- is built, under an advisory lock, so no revision can serve the new
-- retention rule against the old key; and an OLD revision serving after this
-- migration is fine too, since one row per surface still satisfies the new
-- key. Do not roll this back.
DO $$
DECLARE
  old_name TEXT;
BEGIN
  -- 0015 declared the primary key inline, so its name is server-generated.
  -- Find whichever primary key covers exactly the OLD four columns; on a
  -- re-run the surviving key no longer matches and this finds nothing, which
  -- is what makes the migration idempotent.
  SELECT con.conname INTO old_name
  FROM pg_constraint con
  WHERE con.conrelid = 'lemma_form'::regclass
    AND con.contype = 'p'
    AND (
      SELECT array_agg(att.attname::text ORDER BY att.attname)
      FROM unnest(con.conkey) AS k(attnum)
      JOIN pg_attribute att
        ON att.attrelid = con.conrelid AND att.attnum = k.attnum
    ) = ARRAY['lang', 'lemma', 'surface', 'user_id']
  LIMIT 1;

  IF old_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE lemma_form DROP CONSTRAINT %I', old_name);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'lemma_form'::regclass
      AND conname = 'lemma_form_position_key'
  ) THEN
    ALTER TABLE lemma_form
      ADD CONSTRAINT lemma_form_position_key
      PRIMARY KEY (user_id, lang, lemma, position);
  END IF;
END $$;
