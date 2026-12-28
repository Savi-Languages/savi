SELECT show, key, names[2] AS title, saved, ready, next_due FROM episodes
WHERE ($6::boolean OR ready > 0)
  AND ($7 = '' OR strpos(names[3], $7) > 0)
  AND ($8::text IS NULL OR
       (sort_show, show COLLATE "C", names[1], names[2], key COLLATE "C") >
       ($12, $8, $13, $9, $10))
ORDER BY sort_show, show COLLATE "C", names[1], names[2], key COLLATE "C"
LIMIT $11
