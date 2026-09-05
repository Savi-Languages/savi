# episode_profiles

Rebuildable public episode vocabulary cache, introduced in migration `0020_targets.sql`.

`profile_key TEXT PRIMARY KEY` = profile/analyzer version + language + TMDB ID + season + episode. `payload JSONB NOT NULL` = `EpisodeProfile`: language, analyzer version, lemma counts, POS, readings, first cue index/time, shortest example, and capitalization evidence.

Only OpenSubtitles provider material enters this table. Neither private user uploads nor captured transcripts may populate it. The target read computes a SHA-256 content hash from this deterministic serialized profile. Analyzer/POS policy changes must bump `PROFILE_VERSION`, producing a fresh profile. Deleting a row merely forces a refetch/rebuild; this is not an event stream. A profile request validates the identity, analyzer, file-size limit and nonempty cue list before insertion.
