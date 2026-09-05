# episode_targets

Rebuildable per-learner attention-list cache, migration `0021_targets.sql`.

Primary key: `(user_id TEXT, episode_key TEXT)`, where episode_key includes language and the TMDB triple. `payload JSONB NOT NULL` stores one current `TargetResponse`, including profile hash, projection version, sequence, event count, scoring version/evaluation day, generated time and retry deadline. Replaces a prior cached projection rather than appending a new version forever.

Every read/write predicates on the authenticated account. Successful AI selections survive cold starts; rules fallback snapshots retry after five minutes. Changing the learner's event projection or the public profile invalidates the snapshot. These rows are not learning evidence, never sync to the outbox, and can be discarded/rebuilt without losing learning history.
