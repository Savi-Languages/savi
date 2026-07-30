-- SV-30 measured WPM: speech-exposure stats on engagement sessions.
--
-- `speaking_ms` is the overlap-merged duration of actual speech the user was
-- exposed to during the session (subtitle-cue merge for watch/listen/relisten,
-- Whisper/VAD speech time for ambient); `spoken_token_count` is the raw
-- whitespace-token count of that speech — the same WPM convention the show
-- simulation uses. `gloss_mode` ('bare' | 'glossed') records the gloss
-- environment the session ran under, so averages can filter by listening kind.
--
-- All nullable: history and stat-less emitters read as "no WPM datum", never
-- as zero. Both-or-neither on the ms/token pair is enforced at ingest by
-- EngagementSession::sanitize, not by a constraint — a CHECK would reject rows
-- the daemon outbox retries forever.

ALTER TABLE engagement_sessions ADD COLUMN IF NOT EXISTS speaking_ms        BIGINT;
ALTER TABLE engagement_sessions ADD COLUMN IF NOT EXISTS spoken_token_count BIGINT;
ALTER TABLE engagement_sessions ADD COLUMN IF NOT EXISTS gloss_mode         TEXT;
