# review_knowledge_revision

Migration: `0027_review_knowledge_revision.sql`.

Cloud-only projection revision: `user_id TEXT PRIMARY KEY`, `revision BIGINT`.
Advanced in the same transaction as the one-time baseline import, explicit
Known/Learn/Undo actions, newly ingested Japanese word corrections, and validated historical identity links. Replaying an
action UUID does not advance it. `GET /v2/watch-review` returns the revision for
cache invalidation. This is a projection version, not a proficiency score.

`review_analysis_jobs.payload.providerRun` optionally stores a Brainbase thread
receipt (`threadId`, `startedAtMs`). A null thread ID records a submitted intent
whose outcome may be unknown. Lease-fenced updates preserve that receipt across
worker restarts. Receipt-bearing jobs cannot be evicted from the speculative
cache. No API key, bearer token, or private provider response is stored there.


Migration `0028_review_word_corrections.sql` adds a partial index on
`learning_actions(user_id, lemma, occurred_at_ms DESC, id DESC)` for explicit
Japanese Known/flag/mining actions. The latest action per lemma is projected as
`word_confirmed` or `word_learning` evidence when it came from a word-level UI.
Review-generated word events participate in ordering but keep their existing
scoped knowledge record. No recurring Anki seed or passive exposure is admitted
through this path. Older offline events cannot reverse newer corrections.

Cloud word/gloss/target/comprehension consumers use an ephemeral knowledge overlay
keyed by the base event fold and account revision. `knowledge_bucket` is excluded
from serialized event aggregates; imported coverage has no invented learning date.
