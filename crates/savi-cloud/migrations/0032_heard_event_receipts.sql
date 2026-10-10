-- Request-level idempotency, including empty analyses and analyzer upgrades.
-- Insert the receipt and its token encounters in ONE transaction. Do not expire
-- receipts while a client may retry; deleting them reopens duplicate ingestion.
CREATE TABLE IF NOT EXISTS heard_event_receipts (
    user_id TEXT NOT NULL,
    event_id TEXT NOT NULL CHECK (length(event_id) BETWEEN 1 AND 128),
    request_hash TEXT NOT NULL CHECK (length(request_hash) = 64),
    lemmas BIGINT NOT NULL CHECK (lemmas >= 0),
    created_at_ms BIGINT NOT NULL,
    PRIMARY KEY (user_id, event_id)
);
-- Server-only bookkeeping. Even if hosted Postgres default privileges expose
-- new tables to API roles, no direct-client policy grants access to receipts.
ALTER TABLE heard_event_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON heard_event_receipts FROM PUBLIC;
