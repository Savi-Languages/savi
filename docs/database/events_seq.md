# Cloud event sequence

Postgres assigns `seq` from the same `events_seq` sequence across all users
and four tables — [encounters](./token_encounters.md),
[actions](./learning_actions.md), [sessions](./engagement_sessions.md)
and [reviews](./review_events.md). See migrations 0001, 0005 and 0007 in
[the cloud schema](../../crates/savi-cloud/migrations/).

A repeated UUID leaves the existing row intact. Postgres can allocate
a number before detecting that conflict, so gaps are expected. Concurrent
transactions can commit in a different order from sequence allocation.

[Event ingest](../cloud-api/post-events.md) returns the sequence's global
`last_value` as `maxSeq`. Treat it as informational. Clients push events
without maintaining a cursor.
