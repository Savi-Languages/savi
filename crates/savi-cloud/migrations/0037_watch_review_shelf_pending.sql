CREATE INDEX CONCURRENTLY IF NOT EXISTS watch_review_shelf_pending
    ON watch_review(user_id, id COLLATE "C") WHERE (shelf->'lineStartMs') IS NULL;
