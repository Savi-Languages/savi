-- Immutable focus and gloss are enough to screen older, unprojected items.
-- Fetch scheduling actions only for items with the same normalized sense.
SELECT id, payload::jsonb->>'focus' AS focus, payload::jsonb->>'meaning' AS meaning
FROM watch_review
WHERE user_id = $1 AND id <> $2 AND payload::jsonb->>'lang' = $3
  AND payload::jsonb->>'focus' <> ''
  AND (shelf->>'focusKey' IS NULL OR shelf->>'focusKey' = $4)
  AND (shelf->>'state' IS NULL OR
    (shelf->>'state' = 'scheduled' AND shelf->>'dismissed' IS DISTINCT FROM 'true'))
