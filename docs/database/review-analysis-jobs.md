# review_analysis_jobs

Created by `0026_review_pipeline.sql`; subsequent migrations add leases, budgets,
source membership and read indexes. Account and deterministic content ID identify
each durable job. Status, interest, lease, attempts and availability are columns.
The payload holds the contextual source and validated analysis/provider receipt.

`0036_review_job_read_model.sql` adds generated `episode_id`, `episode_group`,
`reason_code`, `has_analysis`, `has_provider_run`, plus `created_at`. Polls select
compact metadata without returning the source or analysis. Indexes support status,
recent jobs and retention age. Generated stored columns rewrite this table under
an exclusive migration lock; schedule deployment accordingly.

Active preparation is capped at 10,000 per account, with 500 additional slots for
actual hovers. Unreferenced completed cache entries can be evicted. Source deletion
currently retires jobs and hides practice while preserving study history and source
evidence; it is not an erasure of transcript text. A purge/retention policy remains
an explicitly open retention concern. Uninterested, uncommitted staging older
than 24 hours expires on new enqueue, in indexed batches of at most 1,000.
Manifested jobs and actual hover evidence are excluded from this cleanup.
