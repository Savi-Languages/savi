SELECT count(*)
FROM watch_review_actions a JOIN watch_review w
  ON w.user_id = a.user_id AND w.id = a.item_id
WHERE a.user_id = $1 AND a.payload::jsonb->>'action' = 'admit'
  AND (a.payload::jsonb->>'atMs')::bigint >= $2
  AND (a.payload::jsonb->>'atMs')::bigint < $3
  AND w.payload::jsonb->>'kind' <> 'discovery'
