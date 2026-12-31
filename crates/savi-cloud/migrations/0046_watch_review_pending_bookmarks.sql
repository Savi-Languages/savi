-- Rebuild old summaries only when a pending bookmark could surface or
-- an action could override the original saved flag, even on scheduled rows.
UPDATE watch_review AS w SET shelf = NULL
WHERE w.shelf IS NOT NULL AND NOT (w.shelf ? 'bookmarked')
  AND ((
    w.shelf->>'state' = 'bookmark'
    AND w.shelf->>'feedback' IS NULL
    AND public.review_index_json(w.payload)->>'kind' = 'bookmark'
    AND public.review_index_json(w.payload)->>'bookmarked' = 'false'
  ) OR EXISTS (
    SELECT 1
    FROM watch_review_actions AS a
    WHERE a.user_id = w.user_id AND a.item_id = w.id
      AND a.payload::jsonb->>'action' IN ('save_bookmark', 'remove_bookmark')
  ));
