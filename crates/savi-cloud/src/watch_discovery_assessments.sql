-- A context payload may also be a raw screenshot. Decode only decisions.
WITH untimed AS MATERIALIZED (
    SELECT key, payload::jsonb AS data FROM watch_review_context
    WHERE user_id = $1 AND CASE WHEN key LIKE 'decision:%'
        THEN payload::jsonb->>'textTiming' = 'untimed' ELSE FALSE END
)
SELECT key, NULL::text AS line_text FROM watch_review_context
WHERE user_id = $1 AND key = ANY($2)
UNION ALL
SELECT key, data->>'lineText' FROM untimed
WHERE data->>'lang' = $3 AND data->>'episodeId' = $4
  AND data->>'lineText' IS NOT NULL
