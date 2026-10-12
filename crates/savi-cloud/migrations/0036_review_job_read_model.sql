-- Hot polling fields are columns; never transfer/parse analysis blobs for status.
ALTER TABLE review_analysis_jobs
 ADD COLUMN episode_id TEXT GENERATED ALWAYS AS (payload::jsonb->'line'->>'episodeId') STORED,
 ADD COLUMN episode_group TEXT GENERATED ALWAYS AS (regexp_replace(payload::jsonb->'line'->>'episodeId','^(reading:[^:]+):[0-9]+$','\1')) STORED,
 ADD COLUMN reason_code TEXT GENERATED ALWAYS AS (payload::jsonb->>'error') STORED,
 ADD COLUMN has_analysis BOOLEAN GENERATED ALWAYS AS (payload::jsonb->'analysis' IS NOT NULL AND payload::jsonb->'analysis'<>'null'::jsonb) STORED,
 ADD COLUMN has_provider_run BOOLEAN GENERATED ALWAYS AS (payload::jsonb->'providerRun' IS NOT NULL AND payload::jsonb->'providerRun'<>'null'::jsonb) STORED,
 ADD COLUMN created_at BIGINT NOT NULL DEFAULT ((extract(epoch FROM clock_timestamp())*1000)::bigint);
CREATE INDEX review_progress_metadata ON review_analysis_jobs(user_id,episode_group,status,available_at);
CREATE INDEX review_retention_age ON review_analysis_jobs(created_at,status);
CREATE INDEX watch_review_actions_item ON watch_review_actions(user_id,item_id,seq);

CREATE INDEX review_abandoned_staging ON review_analysis_jobs(user_id,created_at) WHERE status='staged' AND NOT interested;
