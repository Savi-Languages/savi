-- Also supports installations with the earlier 0026_reading.sql table.
CREATE TABLE IF NOT EXISTS reading_documents (
    user_id TEXT NOT NULL,
    id TEXT NOT NULL,
    document TEXT NOT NULL,
    summary TEXT NOT NULL,
    progress TEXT NOT NULL,
    version BIGINT NOT NULL DEFAULT 1 CHECK (version > 0),
    updated_at_ms BIGINT NOT NULL,
    PRIMARY KEY (user_id, id)
);
CREATE INDEX IF NOT EXISTS reading_documents_recent
    ON reading_documents(user_id, updated_at_ms DESC);
-- Only the backend table owner serves rows through the authenticated API.
ALTER TABLE reading_documents ENABLE ROW LEVEL SECURITY;
