CREATE INDEX CONCURRENTLY IF NOT EXISTS watch_review_shelf_episode
    ON watch_review(user_id, (shelf->>'lang'), (shelf->>'show'), (shelf->>'episodeKey'));
