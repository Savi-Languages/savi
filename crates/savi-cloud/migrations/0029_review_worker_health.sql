-- Shared heartbeat; no account identifiers or subtitle content.
CREATE TABLE IF NOT EXISTS review_worker_health (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    seen_at_ms BIGINT NOT NULL
);
