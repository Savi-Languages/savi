-- Rebuildable Level-2 caches, never synced events. Profiles contain ONLY
-- OpenSubtitles provider data. Private uploads and captured tracks never enter.
CREATE TABLE IF NOT EXISTS episode_profiles (
    profile_key TEXT PRIMARY KEY,
    payload JSONB NOT NULL
);
-- One current snapshot per learner + episode + language, not an append-only
-- cache history on each deck change. The payload includes all version stamps.
CREATE TABLE IF NOT EXISTS episode_targets (
    user_id TEXT NOT NULL,
    episode_key TEXT NOT NULL,
    payload JSONB NOT NULL,
    PRIMARY KEY(user_id, episode_key)
);
