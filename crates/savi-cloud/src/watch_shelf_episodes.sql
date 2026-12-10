, episodes AS (
    SELECT w.shelf->>'show' AS show, w.shelf->>'episodeKey' AS key,
           MIN((w.shelf->>'sortShow') COLLATE "C") AS sort_show,
           MIN(ARRAY[w.shelf->>'sortTitle', w.shelf->>'episodeTitle',
                     w.shelf->>'search'] COLLATE "C") AS names,
           COUNT(*) AS saved,
           COUNT(*) FILTER (WHERE (w.shelf->>'readyAtMs')::bigint <= $4) AS ready,
           MIN((w.shelf->>'readyAtMs')::bigint)
               FILTER (WHERE (w.shelf->>'readyAtMs')::bigint > $4) AS next_due
    FROM shelf_rows w
    WHERE w.shelf->>'lang' = $3
      AND NOT (w.shelf->>'dismissed')::boolean
      AND w.shelf->>'feedback' IS DISTINCT FROM 'already_known'
      AND (w.shelf->>'focus' = '' OR w.shelf->>'focus' NOT IN (
        SELECT k.shelf->>'focus' FROM shelf_rows k WHERE k.shelf->>'lang' = $3
          AND k.shelf->>'feedback' = 'already_known' AND k.shelf->>'focus' IS NOT NULL
      ))
      AND ($5::text IS NULL OR w.shelf->>'show' = $5)
    GROUP BY w.shelf->>'show', w.shelf->>'episodeKey'
)
SELECT show, key, names[2] AS title, saved, ready, next_due FROM episodes
WHERE ($6::boolean OR ready > 0)
  AND ($7 = '' OR strpos(names[3], $7) > 0)
  AND ($8::text IS NULL OR
       (sort_show, show COLLATE "C", names[1], names[2], key COLLATE "C") >
       ($12, $8, $13, $9, $10))
ORDER BY sort_show, show COLLATE "C", names[1], names[2], key COLLATE "C"
LIMIT $11
