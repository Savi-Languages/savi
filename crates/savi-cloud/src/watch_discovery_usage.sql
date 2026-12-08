WITH candidates AS (
    SELECT id FROM watch_review WHERE user_id = $1
      AND payload::jsonb->>'kind' = 'discovery'
      AND (payload::jsonb->>'admittedAtMs')::bigint >= $2
      AND (payload::jsonb->>'admittedAtMs')::bigint < $3
    UNION
    SELECT item_id FROM watch_review_actions WHERE user_id = $1
      AND payload::jsonb->>'action' IN ('admit', 'episode_good', 'episode_again')
      AND (payload::jsonb->>'atMs')::bigint >= $2
      AND (payload::jsonb->>'atMs')::bigint < $3
)
SELECT w.payload, w.due_at_ms, w.dismissed, ARRAY(
    SELECT a.payload FROM watch_review_actions a
    WHERE a.user_id = w.user_id AND a.item_id = w.id ORDER BY a.seq
) AS actions
FROM candidates c JOIN watch_review w ON w.user_id = $1 AND w.id = c.id
WHERE w.payload::jsonb->>'kind' = 'discovery'
