CREATE INDEX CONCURRENTLY IF NOT EXISTS watch_review_source_text
    ON watch_review(user_id,
        (md5(public.review_index_json(payload)->>'lineText')));
