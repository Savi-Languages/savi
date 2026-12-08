SELECT DISTINCT
    CASE WHEN COALESCE(payload::jsonb->>'textTiming', 'timed') = 'timed'
        THEN (payload::jsonb->>'lineStartMs')::bigint END AS start_ms,
    CASE WHEN payload::jsonb->>'textTiming' = 'untimed'
        THEN payload::jsonb->>'lineText' END AS line_text
FROM watch_review
WHERE user_id = $1 AND payload::jsonb->>'lang' = $2
  AND payload::jsonb->>'kind' = 'hover' AND payload::jsonb->>'episodeId' = $3
