-- Durable, conservative request starts; a crash never refunds a possible bill.
-- No transcript, prompt, response, credential or actual-spend claim is stored.
CREATE TABLE IF NOT EXISTS review_analysis_starts (
    user_id TEXT NOT NULL,
    lease TEXT NOT NULL,
    day BIGINT NOT NULL,
    PRIMARY KEY(user_id,lease)
);
CREATE INDEX IF NOT EXISTS idx_review_analysis_starts_day ON review_analysis_starts(day,user_id);
