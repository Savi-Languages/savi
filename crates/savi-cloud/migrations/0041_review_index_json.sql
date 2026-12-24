-- Legacy captures store JSON as text. PostgreSQL cannot cast an escaped
-- NUL to jsonb. Protect literal backslashes first, then use the same
-- prefix-free pairs as watch_shelf::db_label for indexed comparisons.
CREATE OR REPLACE FUNCTION public.review_index_json(raw text) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = '' AS $$
  SELECT CASE WHEN strpos(raw, E'\\u000') = 0 THEN raw::jsonb
    ELSE replace(replace(replace(raw, E'\\\\', E'\\u005c'),
        E'\\u0001', E'\\u0001\\u0002'),
        E'\\u0000', E'\\u0001\\u0001')::jsonb END
$$;

-- Job keys are plain PostgreSQL strings. A NUL-bearing field cannot
-- match one. Decode the remaining pairs on the capture side so that
-- the job lookup still uses idx_review_source_cue.
CREATE OR REPLACE FUNCTION public.review_job_label(encoded text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = '' AS $$
  SELECT CASE WHEN strpos(encoded, chr(1) || chr(1)) = 0
    THEN replace(encoded, chr(1) || chr(2), chr(1)) END
$$;

-- Older previews may already have the two direct casts from 0034.
DROP INDEX IF EXISTS public.watch_review_point;
DROP INDEX IF EXISTS public.watch_review_source_text;
