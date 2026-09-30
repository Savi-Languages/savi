-- Savi owns this projection after a one-time import. Original review actions
-- remain immutable; a confirmed point is projected in the same transaction.
CREATE TABLE IF NOT EXISTS review_baseline_imports(user_id TEXT PRIMARY KEY,imported_at BIGINT NOT NULL);
CREATE TABLE IF NOT EXISTS review_vocabulary(user_id TEXT NOT NULL,id TEXT NOT NULL,forms TEXT[] NOT NULL,payload TEXT NOT NULL,PRIMARY KEY(user_id,id));
CREATE INDEX IF NOT EXISTS review_vocabulary_forms ON review_vocabulary USING GIN(forms);
CREATE TABLE IF NOT EXISTS review_analysis_jobs(
 user_id TEXT NOT NULL,id TEXT NOT NULL,payload TEXT NOT NULL,interested BOOLEAN NOT NULL DEFAULT false,
 status TEXT NOT NULL DEFAULT 'queued',attempts INTEGER NOT NULL DEFAULT 0,lease TEXT NOT NULL DEFAULT '',available_at BIGINT NOT NULL DEFAULT 0,
 PRIMARY KEY(user_id,id)
);
CREATE INDEX IF NOT EXISTS review_analysis_claim ON review_analysis_jobs(available_at,interested) WHERE status IN ('queued','retry','running','ready');
