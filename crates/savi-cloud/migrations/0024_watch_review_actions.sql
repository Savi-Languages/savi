-- Original captured moments remain immutable. Ratings/admissions project from
-- idempotent actions; seq records the transaction order across devices.
CREATE TABLE IF NOT EXISTS watch_review_actions (
 seq BIGSERIAL PRIMARY KEY,
 user_id TEXT NOT NULL,
 id TEXT NOT NULL,
 item_id TEXT NOT NULL,
 payload TEXT NOT NULL,
 UNIQUE(user_id,id),
 FOREIGN KEY(user_id,item_id) REFERENCES watch_review(user_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS watch_review_actions_user ON watch_review_actions(user_id,seq);
