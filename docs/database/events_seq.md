# Table: `events_seq` (SEQUENCE)

> New here? See the [concepts primer](../README.md).

> The cloud's ticket dispenser for the `seq` cursor. Every event that arrives — whether a [`token_encounter`](./token_encounters.md) or a [`learning_action`](./learning_actions.md) — draws the next number from this one shared counter. That number (`seq`) is always-increasing and shared across both tables, so it puts *all* events into a single global order that clients pull through. See the [primer](../README.md).

- **Lives in:** cloud Postgres (savi-cloud) only
- **Defined in:** `crates/savi-cloud/migrations/0001_init.sql`
- **Status:** active
- **Append-only / mutable:** it is a Postgres `SEQUENCE`, not a table — a monotonically-advancing counter. It only moves forward.

## Columns

A sequence has no columns. It is declared as:

```sql
CREATE SEQUENCE IF NOT EXISTS events_seq AS BIGINT;
```

Both `token_encounters.seq` and `learning_actions.seq` default to `nextval('events_seq')`, so every newly-inserted event across *either* table draws the next value from this one shared counter.

## Indexes

N/A (a sequence is not indexed). The `seq` values it produces are indexed on the consuming tables via `idx_enc_user_seq (user_id, seq)` and `idx_act_user_seq (user_id, seq)`.

## Semantics

- **Assignment:** on `INSERT` into either event table, the row's `seq` is assigned `nextval('events_seq')`. Because both tables share one sequence, encounters and actions are totally ordered against each other — there is a single global event order per cloud instance.
- **Idempotency interaction:** ingest uses `ON CONFLICT (id) DO NOTHING`, so a replayed UUID stores nothing and consumes no new `seq` (the conflicting row keeps its original `seq`). `seq` therefore tracks *stored* events, not push attempts.
- **As the pull cursor:** `GET /v1/events?since=<seq>` returns rows from both tables with `seq > since`, ordered by `seq`, and reports the max `seq` seen as the new `cursor`. Clients persist that cursor (the daemon in [`sync_state.last_pulled_seq`](./sync_state.md)) and pass it as `since` next time.
- **Global `last_value` vs per-user cursor (don't confuse them).** `events_seq` is a *single global* sequence. `PushResponse.max_seq` is its `last_value` (`SELECT COALESCE(last_value, 0) FROM events_seq`) and is therefore **global** — it advances when *any* user stores an event. A client's pull cursor (`last_pulled_seq`) is **per-user**: the max `seq` of rows returned *for that user*. Clients track the per-user cursor and **never** persist the global `last_value` as a cursor — doing so would skip the user's own future events (those events get `seq` values the user hasn't pulled yet). Because the global sequence interleaves all users, a single user's `seq` values may have **gaps** — the pull protocol tolerates this (it filters by `seq > since` per user, so gaps cost nothing).
- **Authority:** this sequence is the cloud's source of truth for ordering. The daemon's local `sync_state` cursor merely tracks how far it has consumed; it does not assign `seq`.

## Related

- Consuming tables: [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md)
- Client-side cursor: [`sync_state`](./sync_state.md)
- Pull endpoint: [`GET /v1/events`](../cloud-api/get-events.md); ingest: [`POST /v1/events`](../cloud-api/post-events.md)
