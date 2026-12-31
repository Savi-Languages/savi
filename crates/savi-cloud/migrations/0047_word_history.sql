-- Derived timeline index, including misses. Do not rewrite the score log.
CREATE TABLE IF NOT EXISTS word_history_forms (
    user_id TEXT NOT NULL,
    lang TEXT NOT NULL,
    surface TEXT NOT NULL CHECK (octet_length(surface) <= 512),
    lemma TEXT,
    PRIMARY KEY (user_id, lang, surface)
);

-- Keep clears separate from the rebuildable index and the learner's scores.
CREATE TABLE IF NOT EXISTS word_history_clears (
    user_id TEXT NOT NULL,
    lang TEXT NOT NULL,
    term TEXT NOT NULL CHECK (octet_length(term) BETWEEN 1 AND 512),
    through_ms BIGINT NOT NULL,
    PRIMARY KEY (user_id, lang, term)
);

ALTER TABLE word_history_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE word_history_clears ENABLE ROW LEVEL SECURITY;

-- Link each explicit check to its accepted grade. No line or media copy.
CREATE TABLE IF NOT EXISTS word_history_checks (
    user_id TEXT NOT NULL,
    action_id TEXT NOT NULL,
    lang TEXT NOT NULL,
    term TEXT NOT NULL CHECK (octet_length(term) BETWEEN 1 AND 512),
    at_ms BIGINT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('reading','listening','production')),
    rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 4),
    PRIMARY KEY (user_id, action_id),
    FOREIGN KEY (user_id, action_id) REFERENCES watch_review_actions(user_id,id)
        ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_word_history_checks
    ON word_history_checks(user_id,lang,term,at_ms);
ALTER TABLE word_history_checks ENABLE ROW LEVEL SECURITY;
