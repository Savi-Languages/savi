CREATE TABLE IF NOT EXISTS review_content_manifests (
    user_id TEXT NOT NULL,
    source_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY(user_id,source_id)
);
-- Locate another live analysis of the same exact source cue across policy
-- versions. Hash narrows the index; readers also compare the original text.
CREATE INDEX IF NOT EXISTS idx_review_live_source
ON review_analysis_jobs(user_id,
    (replace(payload::jsonb->'line'->>'episodeId',':','_')),
    (payload::jsonb->'line'->>'lineStartMs'),
    (md5(payload::jsonb->'line'->>'lineText')))
WHERE status NOT IN ('staged','superseded');

-- Hover lookup must also find retired cues so a different window of context
-- cannot resurrect deleted material.
CREATE INDEX IF NOT EXISTS idx_review_source_cue
ON review_analysis_jobs(user_id,
    (replace(payload::jsonb->'line'->>'episodeId',':','_')),
    (payload::jsonb->'line'->>'lineStartMs'),
    (md5(payload::jsonb->'line'->>'lineText')));

CREATE INDEX IF NOT EXISTS idx_review_manifest_episode
ON review_content_manifests(user_id,(payload::jsonb->>'episodeId'));
