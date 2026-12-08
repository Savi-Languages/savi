-- Recent interests guide the tutor. Only these 100 items need feedback.
WITH selected AS MATERIALIZED (
    SELECT id, payload, due_at_ms, dismissed
    FROM watch_review WHERE user_id = $1
      AND payload::jsonb->>'lang' = $2 AND payload::jsonb->>'kind' = 'hover'
    ORDER BY (payload::jsonb->>'createdAtMs')::bigint DESC, id LIMIT 100
)
SELECT w.payload, w.due_at_ms, w.dismissed, ARRAY(
    SELECT a.payload FROM watch_review_actions a
    WHERE a.user_id = $1 AND a.item_id = w.id ORDER BY a.seq
) AS actions FROM selected w
ORDER BY (w.payload::jsonb->>'createdAtMs')::bigint DESC, w.id
