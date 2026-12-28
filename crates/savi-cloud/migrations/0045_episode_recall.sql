-- Immutable first view and first answers for up to five exact cue pairs.
-- No text, document name, URL or media.
CREATE TABLE IF NOT EXISTS episode_recall (
    user_id TEXT NOT NULL,
    version_key TEXT NOT NULL,
    slot SMALLINT NOT NULL CHECK (slot BETWEEN 0 AND 10),
    record TEXT NOT NULL,
    PRIMARY KEY (user_id, version_key, slot)
);

ALTER TABLE episode_recall ENABLE ROW LEVEL SECURITY;
