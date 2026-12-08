-- Immutable learning targets only. Older writers may leave the projection
-- absent; the caller verifies those forms with the identical Unicode rules.
SELECT DISTINCT payload::jsonb->>'focus' AS focus
FROM watch_review
WHERE user_id = $1 AND payload::jsonb->>'lang' = $2
  AND payload::jsonb->>'focus' <> ''
  AND ($3::text[] IS NULL OR shelf->>'focusKey' IS NULL
       OR shelf->>'focusKey' = ANY($3))
