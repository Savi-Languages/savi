-- SV-30 follow-up: cache user-uploaded subtitle files under their episode
-- identity, so a simulation re-run never re-prompts for a file the user
-- already provided (and never spends OpenSubtitles quota on it).
--
-- RAW file content by design: re-runs re-parse with the current analyzer, so
-- lemmatization improvements propagate to old uploads. OpenSubtitles
-- downloads are deliberately NOT cached (SV-30 decision — key rotation is the
-- quota mitigation); this table holds only files the user handed us.
CREATE TABLE IF NOT EXISTS subtitle_uploads (
    user_id TEXT NOT NULL,
    lang TEXT NOT NULL,
    tmdb_id BIGINT NOT NULL,
    season_number INT NOT NULL,
    episode_number INT NOT NULL,
    file_name TEXT,
    content TEXT NOT NULL,
    created_at_ms BIGINT NOT NULL,
    PRIMARY KEY (user_id, lang, tmdb_id, season_number, episode_number)
);
