, selected AS (
    SELECT w.id, w.shelf
    FROM shelf_rows w
    WHERE w.shelf->>'lang' = $3
      AND NOT (w.shelf->>'dismissed')::boolean
      AND w.shelf->>'feedback' IS DISTINCT FROM 'already_known'
      AND (w.shelf->>'focus' = '' OR w.shelf->>'focus' NOT IN (
        SELECT k.shelf->>'focus' FROM shelf_rows k WHERE k.shelf->>'lang' = $3
          AND k.shelf->>'feedback' = 'already_known' AND k.shelf->>'focus' IS NOT NULL
      ))
      AND w.shelf->>'show' = $4 AND w.shelf->>'episodeKey' = $5
      AND ($11::text[] IS NULL OR w.id = ANY($11))
      AND (w.shelf->>'readyAtMs')::bigint <= $6
      AND ($7::bigint IS NULL OR
       ((w.shelf->>'lineStartMs')::bigint,
        (w.shelf->>'createdAtMs')::bigint, w.id COLLATE "C") > ($7, $8, $9))
    ORDER BY (w.shelf->>'lineStartMs')::bigint,
         (w.shelf->>'createdAtMs')::bigint, w.id COLLATE "C"
    LIMIT $10
)
SELECT original.payload, (selected.shelf - ARRAY['lang','show','focus','episodeKey','episodeTitle','readyAtMs','sortShow','sortTitle','search','lineStartMs','createdAtMs'])::text AS review
FROM selected JOIN watch_review original ON original.user_id=$1 AND original.id=selected.id
ORDER BY (selected.shelf->>'lineStartMs')::bigint,
         (selected.shelf->>'createdAtMs')::bigint, selected.id COLLATE "C"
