-- Text already saved with explicit Reading sync consent. Analysis still needs
-- saviBackgroundReview opt-in, checked by the source worker and again by AI jobs.
CREATE TABLE review_reading_sources (
 user_id TEXT NOT NULL, document_id TEXT NOT NULL, next_sentence INTEGER NOT NULL DEFAULT 0, total_sentences INTEGER NOT NULL,
 available_at BIGINT NOT NULL DEFAULT 0, blocked BOOLEAN NOT NULL DEFAULT FALSE,
 PRIMARY KEY(user_id,document_id),
 FOREIGN KEY(user_id,document_id) REFERENCES reading_documents(user_id,id) ON DELETE CASCADE
);
CREATE INDEX review_reading_sources_ready ON review_reading_sources(available_at) WHERE next_sentence<total_sentences;
-- 0044 installs the trigger and backfills existing documents on both
-- clean databases and previews with the original 0035 already applied.
