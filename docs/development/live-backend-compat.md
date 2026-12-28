# Live backend compatibility before SV-61

## Release boundary

On October 9, 2026 the deployed revision `savi-cloud-mobile-d5a601c0`
exposed nine authenticated method and path combinations outside main's
history. Reading, card generation, dictionary lookup and tokenization
have since shipped on main. Keep those handlers, including partial Reading
updates, source cues, context-specific card caching and the Review shelf.

This change restores [episode study](../cloud-api/post-study-episode.md).
Cloud and desktop compute the same report from their own vocabulary
projections. Analyzing a transcript records no encounters. Japanese
dictionary lookups also return reference levels and community mnemonics.

[Saved text](../cloud-api/post-watch-review.md) without timestamps uses
`textTiming: "untimed"`. A zero-length placeholder carries no audio or
image. Keep its identity and review history across duplicate saves, page
loads and selections. A legacy clip that starts at zero and has a later
end time still plays normally.

## Storage and verification

Use main's `0034_reading_documents.sql` upgrade path, including for
installations that already have the earlier Reading table. This change
adds no migration. Preserve Review shelf invalidation and restrict action
replay after a save to the account and item returned.

- `live_route_compat` checks all nine authenticated method and path pairs.
- `mobile_study` checks annotation order, compound parts, vocabulary
  projections, dictionary metadata and isolation between learners.
- `reading`, `postgres_reading` and `review_card` cover version conflicts,
  ownership and reopening the right explanation for a scene.
- `watch_review` exercises timed and untimed saves, grading, duplicate
  capture and pagination in memory and on isolated PostgreSQL.
- The opt-in `reading_tolerates_existing_pooler_statement_names` test
  reserves 4,096 names on a single PostgreSQL connection. All four
  Reading queries use unnamed statements. This exercises the protocol
  conflict without requiring a production pooler.

Ship this compatibility change before #85. Reconcile the egress changes
with the resulting main branch and retest them before release. If a
release regresses, roll back to a verified compatible service revision.
Keep learner data and the existing schema intact.
