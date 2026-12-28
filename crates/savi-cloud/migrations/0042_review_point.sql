CREATE INDEX CONCURRENTLY IF NOT EXISTS watch_review_point
    ON watch_review(user_id,
        (public.review_index_json(payload)->'learningPoint'->>'id'));
