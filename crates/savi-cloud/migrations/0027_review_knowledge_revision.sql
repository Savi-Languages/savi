-- A revision is advanced in the same transaction as an explicit knowledge
-- correction or baseline import. Readers may invalidate cached decisions.
CREATE TABLE IF NOT EXISTS review_knowledge_revision (
    user_id TEXT PRIMARY KEY,
    revision BIGINT NOT NULL DEFAULT 0
);
