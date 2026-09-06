-- Sentence interests are private, durable review items, not vocabulary grades.
CREATE TABLE IF NOT EXISTS watch_review (
 user_id TEXT NOT NULL,
 id TEXT NOT NULL,
 payload TEXT NOT NULL,
 due_at_ms BIGINT NOT NULL,
 dismissed BOOLEAN NOT NULL DEFAULT FALSE,
 PRIMARY KEY (user_id,id)
);
CREATE INDEX IF NOT EXISTS watch_review_due ON watch_review(user_id,dismissed,due_at_ms);
