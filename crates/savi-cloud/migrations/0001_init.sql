-- savi-cloud schema. Append-only event log, one monotonic sequence stamping
-- both tables so the pull stream is globally ordered. Idempotency is the
-- client-generated UUID primary key. Derived state is never stored here — it
-- is recomputed from these events by savi-core.

CREATE SEQUENCE IF NOT EXISTS events_seq AS BIGINT;

CREATE TABLE IF NOT EXISTS token_encounters (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL,
    seq            BIGINT NOT NULL DEFAULT nextval('events_seq'),
    lang           TEXT NOT NULL,
    surface        TEXT NOT NULL,
    reading        TEXT,
    pos            TEXT,
    source         TEXT,
    occurred_at_ms BIGINT NOT NULL,
    created_at_ms  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_enc_user_seq ON token_encounters (user_id, seq);
CREATE INDEX IF NOT EXISTS idx_enc_user_lang ON token_encounters (user_id, lang, occurred_at_ms);

CREATE TABLE IF NOT EXISTS learning_actions (
    id             TEXT PRIMARY KEY,
    user_id        TEXT NOT NULL,
    seq            BIGINT NOT NULL DEFAULT nextval('events_seq'),
    kind           TEXT NOT NULL,
    lang           TEXT NOT NULL,
    lemma          TEXT NOT NULL,
    pos            TEXT,
    source         TEXT,
    interval_days  BIGINT,
    occurred_at_ms BIGINT NOT NULL,
    created_at_ms  BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_act_user_seq ON learning_actions (user_id, seq);
CREATE INDEX IF NOT EXISTS idx_act_user_lang ON learning_actions (user_id, lang, occurred_at_ms);

-- Mutable profile/settings — last-write-wins by (version, updated_at_ms).
CREATE TABLE IF NOT EXISTS settings (
    user_id       TEXT NOT NULL,
    key           TEXT NOT NULL,
    value         JSONB NOT NULL,
    version       BIGINT NOT NULL DEFAULT 0,
    updated_at_ms BIGINT NOT NULL,
    PRIMARY KEY (user_id, key)
);
