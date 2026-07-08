-- Google Drive token broker (audio sync). The cloud brokers OAuth for the
-- user's OWN Drive: it exchanges the consent code, keeps the refresh token,
-- and mints short-lived access tokens for signed-in clients. Audio bytes
-- never pass through the cloud — only the credential does.

-- One Google refresh token per user. `refresh_token_enc` is AES-256-GCM
-- sealed by the app (12-byte nonce || ciphertext || 16-byte tag); the key
-- lives ONLY in the DRIVE_TOKEN_KEY env var, never in this database — a DB
-- dump alone yields nothing. There is NO route that reads this back out.
--
-- `confirmed` defends against OAuth account-linking CSRF: the browser
-- callback can't prove it's the user who started the dance (the desktop
-- consent runs in the system browser, outside any savi session), so a link
-- lands UNCONFIRMED and is unusable until the signed-in app calls
-- POST /v2/drive/confirm — with `google_email` shown to the user, so a
-- foreign account planted by an attacker-completed callback is visible.
CREATE TABLE IF NOT EXISTS drive_tokens (
    user_id           TEXT PRIMARY KEY,
    refresh_token_enc BYTEA  NOT NULL,
    google_email      TEXT,
    confirmed         BOOLEAN NOT NULL DEFAULT FALSE,
    scope             TEXT   NOT NULL,
    created_at_ms     BIGINT NOT NULL,
    updated_at_ms     BIGINT NOT NULL
);

-- Single-use OAuth dance state: CSRF binding (`state` ties the callback to the
-- user who started it) + the PKCE verifier (never leaves the cloud). Rows are
-- consumed on first use and expire after 10 minutes (checked on take; stale
-- rows are also swept lazily on each put).
CREATE TABLE IF NOT EXISTS drive_oauth_states (
    state         TEXT   PRIMARY KEY,
    user_id       TEXT   NOT NULL,
    pkce_verifier TEXT   NOT NULL,
    created_at_ms BIGINT NOT NULL
);
