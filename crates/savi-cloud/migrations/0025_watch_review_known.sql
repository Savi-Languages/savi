-- Preserve the learner's previous explicit "already known" clicks as the same
-- exact-focus knowledge evidence new clicks now write. Never tokenize the line
-- or promote its other words. Original action IDs/times make this retry-safe.
INSERT INTO learning_actions
    (id, user_id, kind, lang, lemma, source, occurred_at_ms, created_at_ms)
SELECT a.id, a.user_id, 'marked_known',
       w.payload::jsonb->>'lang', trim(w.payload::jsonb->>'focus'),
       'watch-review:' || a.item_id,
       (a.payload::jsonb->>'atMs')::bigint,
       (a.payload::jsonb->>'atMs')::bigint
FROM watch_review_actions a
JOIN watch_review w ON w.user_id=a.user_id AND w.id=a.item_id
WHERE a.payload::jsonb->>'action'='already_known'
  AND coalesce(trim(w.payload::jsonb->>'focus'),'')<>''
ON CONFLICT (id) DO NOTHING;
