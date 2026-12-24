CREATE INDEX CONCURRENTLY IF NOT EXISTS watch_review_shelf_known
    ON watch_review(user_id, (shelf->>'lang'), (shelf->>'focus'))
    WHERE shelf->>'feedback' = 'already_known';
