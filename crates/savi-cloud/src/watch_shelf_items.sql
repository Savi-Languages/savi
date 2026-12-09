SELECT (w.payload::jsonb || (w.shelf - ARRAY['lang','show','focus','episodeKey','episodeTitle','readyAtMs','sortShow','sortTitle','search']))::text AS item
FROM watch_review w
    WHERE w.user_id = $1 AND w.shelf->>'lang' = $2
      AND NOT (w.shelf->>'dismissed')::boolean
      AND w.shelf->>'feedback' IS DISTINCT FROM 'already_known'
      AND (w.shelf->>'focus' = '' OR NOT EXISTS (
        SELECT 1 FROM watch_review k WHERE k.user_id = w.user_id
          AND k.shelf->>'lang' = w.shelf->>'lang'
          AND k.shelf->>'feedback' = 'already_known'
          AND k.shelf->>'focus' = w.shelf->>'focus'
      ))
  AND w.shelf->>'show' = $3 AND w.shelf->>'episodeKey' = $4
  AND ($10::text[] IS NULL OR w.id = ANY($10))
  AND (w.shelf->>'readyAtMs')::bigint <= $5
  AND ($6::bigint IS NULL OR
       ((w.payload::jsonb->>'lineStartMs')::bigint,
        (w.payload::jsonb->>'createdAtMs')::bigint, w.id COLLATE "C") > ($6, $7, $8))
ORDER BY (w.payload::jsonb->>'lineStartMs')::bigint,
         (w.payload::jsonb->>'createdAtMs')::bigint, w.id COLLATE "C"
LIMIT $9
