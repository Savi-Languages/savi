-- SV-30 show selector: user-supplied third-party API keys (quota rotation)
-- and persisted simulation results. All idempotent — re-applied on every boot.
--
-- None of these are event streams: api_keys rows are user-managed
-- credentials, and the three show_simulation* tables are DERIVED output of a
-- deterministic simulation over the (real) event log — deletable and
-- replaceable, outside hard constraint #3.

-- The user's own keys for third-party services (OpenSubtitles today).
-- `provider` is the extension axis: a future key kind is a new provider
-- value, not a schema change. Multiple keys per provider are the quota
-- mitigation: when one key exhausts its daily download allowance the fetch
-- path rotates to the next.
CREATE TABLE IF NOT EXISTS api_keys (
  id                 TEXT PRIMARY KEY,
  user_id            TEXT NOT NULL,
  provider           TEXT NOT NULL,
  key_value          TEXT NOT NULL,
  label              TEXT,
  -- 0 = usable; otherwise skip this key until the given UTC instant (the
  -- provider's quota reset — OpenSubtitles resets at UTC midnight).
  exhausted_until_ms BIGINT NOT NULL DEFAULT 0,
  created_at_ms      BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_keys_user_provider
  ON api_keys (user_id, provider, created_at_ms);

-- One persisted simulation per user + language + show + season. Re-running
-- REPLACES the row (new id, children cascade) — the watchlist shows the
-- latest evaluation, and history lives nowhere (derived data).
CREATE TABLE IF NOT EXISTS show_simulations (
  id                    TEXT PRIMARY KEY,
  user_id               TEXT NOT NULL,
  lang                  TEXT NOT NULL,
  tmdb_id               BIGINT NOT NULL,
  season_number         INT NOT NULL,
  title                 TEXT NOT NULL,
  poster_url            TEXT,
  rating                DOUBLE PRECISION,
  episode_count         INT NOT NULL,
  total_runtime_minutes DOUBLE PRECISION NOT NULL,
  known_ratio           DOUBLE PRECISION NOT NULL,
  gain_per_hour         DOUBLE PRECISION NOT NULL,
  gained_count          INT NOT NULL,
  words_per_minute      DOUBLE PRECISION NOT NULL,
  speaking_ms           BIGINT NOT NULL,
  token_count           BIGINT NOT NULL,
  reviews_per_day       DOUBLE PRECISION NOT NULL,
  view_minutes_per_day  DOUBLE PRECISION NOT NULL,
  -- Whether the simulated watching had inline glossing on. Shown directly on
  -- the watchlist because it changes how known_ratio reads: glossed shows are
  -- ~fully comprehensible (the ratio measures cognitive load), unglossed
  -- shows stand or fall on it.
  watch_glossed         BOOLEAN NOT NULL DEFAULT TRUE,
  sim_days              INT NOT NULL,
  created_at_ms         BIGINT NOT NULL,
  UNIQUE (user_id, lang, tmdb_id, season_number)
);

CREATE INDEX IF NOT EXISTS idx_show_simulations_user_lang
  ON show_simulations (user_id, lang, created_at_ms DESC);

-- Genres normalized out (the watchlist filters by genre; no JSON in cells).
CREATE TABLE IF NOT EXISTS show_simulation_genres (
  simulation_id TEXT NOT NULL REFERENCES show_simulations(id) ON DELETE CASCADE,
  genre         TEXT NOT NULL,
  PRIMARY KEY (simulation_id, genre)
);

-- One row per gained lemma — powers the distribution panel and stays
-- re-aggregable. band/supersense are NULL for languages without frequency
-- or supersense data (Japanese).
CREATE TABLE IF NOT EXISTS show_simulation_gains (
  simulation_id      TEXT NOT NULL REFERENCES show_simulations(id) ON DELETE CASCADE,
  lemma              TEXT NOT NULL,
  end_stability_days DOUBLE PRECISION NOT NULL,
  band               INT,
  supersense         TEXT,
  PRIMARY KEY (simulation_id, lemma)
);
