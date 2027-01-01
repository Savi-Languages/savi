-- Legacy capture payloads may contain escaped NUL, which jsonb rejects.
-- Include those candidates and check the original decoded values in Rust.
SELECT w.payload, w.due_at_ms, w.dismissed, ARRAY(
    SELECT a.payload FROM watch_review_actions a
    WHERE a.user_id = w.user_id AND a.item_id = w.id ORDER BY a.seq
) AS actions
FROM watch_review w
WHERE w.user_id = $1 AND ($2::text IS NULL OR w.id = $2)
  AND CASE WHEN strpos(w.payload, $3) > 0 THEN TRUE
           WHEN $5::text IS NOT NULL THEN
             lower(split_part(w.payload::jsonb->>'lang', '-', 1)
                   COLLATE "C") = $5
           ELSE w.payload::jsonb @> $4::text::jsonb END
