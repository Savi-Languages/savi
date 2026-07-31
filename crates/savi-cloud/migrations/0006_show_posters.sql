-- SV-22: cached artwork lookups for the Re-listen shows grid.
--
-- Deliberately GLOBAL — no user_id. A show's poster is a fact about the show,
-- not about a user, so one lookup serves everyone and TMDB is queried once per
-- show rather than once per show per account. The privacy cost is that the
-- cloud learns "someone watched X", which it already learns from
-- token_encounters.source; it does NOT learn who.
--
-- Only the TMDB *path* is stored, never image bytes: the images live on a
-- public CDN and the browser fetches them directly, so Savi stays out of the
-- media path (the same posture as the Drive token broker).

CREATE TABLE IF NOT EXISTS show_posters (
    -- "netflix:80209013" where a stable platform id exists, else
    -- "name:<lowercased cleaned title>" so name-only shows still cache.
    show_key      TEXT PRIMARY KEY,
    -- What we actually searched for, kept for debugging a bad match.
    title         TEXT,
    year          INTEGER,
    -- TMDB path like "/abc123.jpg"; NULL when nothing matched.
    poster_path   TEXT,
    backdrop_path TEXT,
    tmdb_id       BIGINT,
    tmdb_kind     TEXT,          -- 'tv' | 'movie'
    -- Negative caching. Without this, every unmatched show re-queries TMDB on
    -- every grid render for as long as it stays unmatched.
    miss          BOOLEAN NOT NULL DEFAULT FALSE,
    fetched_at_ms BIGINT NOT NULL
);

-- Serves the TTL sweep (refresh hits after 90d, misses after 7d).
CREATE INDEX IF NOT EXISTS idx_show_posters_fetched
    ON show_posters (fetched_at_ms);
