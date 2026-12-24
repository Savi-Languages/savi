CREATE INDEX CONCURRENTLY IF NOT EXISTS watch_review_actions_item_seq
    ON watch_review_actions(user_id, item_id, seq);
