# review_knowledge_revision

Migration: `0027_review_knowledge_revision.sql`.

Cloud-only projection revision: `user_id TEXT PRIMARY KEY`, `revision BIGINT`.
Advanced in the same transaction as the one-time baseline import, explicit
Known/Learn/Undo actions and validated historical identity links. Replaying an
action UUID does not advance it. `GET /v2/watch-review` returns the revision for
cache invalidation. This is a projection version, not a proficiency score.

`review_analysis_jobs.payload.providerRun` optionally stores a Brainbase thread
receipt (`threadId`, `startedAtMs`). A null thread ID records a submitted intent
whose outcome may be unknown. Lease-fenced updates preserve that receipt across
worker restarts. Receipt-bearing jobs cannot be evicted from the speculative
cache. No API key, bearer token, or private provider response is stored there.
