-- Older captures omit textTiming. Untimed passages share a zero timestamp,
-- so match the trimmed text as well. The trim set is Unicode White_Space,
-- including ideographic space, as used by Rust str::trim().
WITH cue AS (
    SELECT w.id, w.payload, w.due_at_ms, w.dismissed
    FROM watch_review w
    WHERE w.user_id = $1 AND w.payload::jsonb->>'lang' = $2
      AND w.payload::jsonb->>'episodeId' = $3
      AND (w.payload::jsonb->>'lineStartMs')::bigint = $4
      AND COALESCE(w.payload::jsonb->>'textTiming', 'timed') = $5
      AND ($5 <> 'untimed' OR btrim(w.payload::jsonb->>'lineText',
          U&'\0009\000A\000B\000C\000D\0020\0085\00A0\1680' ||
          U&'\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A' ||
          U&'\2028\2029\202F\205F\3000') = $6)
    ORDER BY w.due_at_ms, w.id
    LIMIT 1
)
SELECT cue.*, ARRAY(
    SELECT a.payload FROM watch_review_actions a
    WHERE a.user_id = $1 AND a.item_id = cue.id ORDER BY a.seq
) AS actions
FROM cue
