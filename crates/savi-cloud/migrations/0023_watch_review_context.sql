-- Per-user decision audit and supplemental Anki evidence snapshots.
-- Neither is part of the learned-word grade/event stream.
CREATE TABLE IF NOT EXISTS watch_review_context (
 user_id TEXT NOT NULL,
 key TEXT NOT NULL,
 payload TEXT NOT NULL,
 updated_at_ms BIGINT NOT NULL,
 PRIMARY KEY(user_id,key)
);
CREATE INDEX IF NOT EXISTS watch_review_context_recent ON watch_review_context(user_id,updated_at_ms DESC);
