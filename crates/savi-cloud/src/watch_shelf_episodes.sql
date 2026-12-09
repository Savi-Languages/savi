WITH episodes AS (
    SELECT w.shelf->>'show' AS show, w.shelf->>'episodeKey' AS key,
           MIN((w.shelf->>'sortShow') COLLATE "C") AS sort_show,
           MIN(ARRAY[w.shelf->>'sortTitle', w.shelf->>'episodeTitle',
                     w.shelf->>'search'] COLLATE "C") AS names,
           COUNT(*) AS saved,
           COUNT(*) FILTER (WHERE (w.shelf->>'readyAtMs')::bigint <= $3) AS ready,
           MIN((w.shelf->>'readyAtMs')::bigint)
               FILTER (WHERE (w.shelf->>'readyAtMs')::bigint > $3) AS next_due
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
      AND ($4::text IS NULL OR w.shelf->>'show' = $4)
    GROUP BY w.shelf->>'show', w.shelf->>'episodeKey'
)
SELECT show, key, names[2] AS title, saved, ready, next_due FROM episodes
WHERE ($5::boolean OR ready > 0)
  AND ($6 = '' OR strpos(names[3], $6) > 0)
  AND ($7::text IS NULL OR
       (sort_show, show COLLATE "C", names[1], names[2], key COLLATE "C") >
       ($11, $7, $12, $8, $9))
ORDER BY sort_show, show COLLATE "C", names[1], names[2], key COLLATE "C"
LIMIT $10
