# Table: `sync_state`

> New here? See the [concepts primer](../README.md).

> A one-row bookmark. It remembers how far the daemon has read through the cloud's event log — specifically the highest `seq` it has already pulled. (`seq` is the always-increasing number the cloud stamps on every event to give one global pull order; see the [primer](../README.md).) Next pull asks the cloud for "everything after this number."

- **Lives in:** local SQLite (daemon) only
- **Defined in:** `crates/savi-core/src/store.rs` (SQLite, user_version 3)
- **Status:** active
- **Append-only / mutable:** mutable, but exactly one row (`CHECK (id = 1)`). The cursor only advances — it is updated in place with `MAX(last_pulled_seq, ?)`, never rewound. (This is sync bookkeeping, not an event; the append-only/immutable rule applies to the event tables.)

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | INTEGER | no | PRIMARY KEY with `CHECK (id = 1)` — enforces a single row. Seeded by `INSERT OR IGNORE (1, 0)` at migration. |
| `last_pulled_seq` | INTEGER | no | Highest cloud `seq` already pulled; `DEFAULT 0` (0 before any pull). |

## Indexes

None (single-row table; the primary key is sufficient).

## Semantics

- **Cursor for `GET /v1/events?since=<seq>`:** the daemon passes `last_pulled_seq` as `since`; the cloud returns events with `seq > since` and a new `cursor` (the max `seq` seen). The daemon then advances via `set_last_pulled_seq`, which applies `MAX(last_pulled_seq, ?)` so a stale or out-of-order page can never rewind the cursor.
- **Overlap window + dedupe:** because the cloud's pull can include a small overlap and the event tables are idempotent on UUID, re-pulling an already-seen range merges cleanly (`INSERT OR IGNORE`), so an imprecise cursor is always safe.
- **Local-only:** the cursor is per-device bookkeeping; it is never synced. The cloud's authority is its own `events_seq` SEQUENCE, not this table.
- **Not a Level-2 projection:** holds no derived learning state — purely sync position.

## Related

- Cloud pull it drives: [`GET /v1/events`](../cloud-api/get-events.md)
- Server-side counterpart: [`events_seq`](./events_seq.md)
- Synced event streams: [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md)
