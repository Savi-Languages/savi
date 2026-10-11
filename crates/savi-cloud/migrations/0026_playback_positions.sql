-- Per-episode re-listen resume points (SV-59 follow-up).
--
-- Mutable and last-write-wins, like `settings` — NOT an event stream: a resume
-- point is "where am I", not learning history, and nothing derives from it.
-- `episode_key` is the SHA-256 (lowercase hex) of the episode's durable
-- identity (capture id, or `ingest:<path>` for a legacy/ingested episode).
-- Hashed on the client, so no title or path ever reaches the cloud or its
-- request logs, and the key is URL-safe and fixed-length.
-- `position_ms = 0` is a "finished / start fresh" tombstone, so finishing on
-- one device beats an older mid-episode position saved on another.
CREATE TABLE IF NOT EXISTS playback_positions (
    user_id       TEXT   NOT NULL,
    episode_key   TEXT   NOT NULL,
    position_ms   BIGINT NOT NULL,
    duration_ms   BIGINT,
    updated_at_ms BIGINT NOT NULL,
    PRIMARY KEY (user_id, episode_key)
);
