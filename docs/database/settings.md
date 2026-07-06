# Table: `settings`

> New here? See the [concepts primer](../README.md).

> The one place data is *edited in place*. Everything else in Savi is an append-only event log (see the [primer](../README.md)); user profile and settings are the deliberate exception — a simple per-user key→value store. When two devices change the same setting, the most recent write wins (**last-write-wins**), rather than the conflict-free event merge the rest of the system uses.

- **Lives in:** cloud Postgres (savi-cloud) only
- **Defined in:** `crates/savi-cloud/migrations/0001_init.sql`
- **Status:** active
- **Append-only / mutable:** **mutable** — the one deliberate exception to the append-only event model. Settings/profile are the "mutable bits" that are reconciled last-write-wins (LWW), not modeled as an event log.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | TEXT | no | Part of the composite PRIMARY KEY `(user_id, key)`. Owner of the setting. |
| `key` | TEXT | no | Part of the composite PRIMARY KEY `(user_id, key)`. Setting name. |
| `value` | JSONB | no | Setting value as JSON. |
| `version` | BIGINT | no | LWW version counter; `DEFAULT 0`. |
| `updated_at_ms` | BIGINT | no | Last write time; the LWW tiebreaker. |

## Indexes

The composite PRIMARY KEY `(user_id, key)` provides the only index — sufficient for the per-user point reads/writes this table sees.

## Semantics

- **Last-write-wins:** a write applies iff its `updated_at_ms >=` the stored row's (ties accept); `version` increments server-side on each accepted write. This is the explicitly-chosen strategy for mutable data, deliberately separate from the conflict-free append-only event log — see CLAUDE.md ("Mutable bits (settings/profile) are last-write-wins").
- **Not an event stream:** no `id`/`seq`, not part of the `events_seq`-ordered pull, and not idempotency-keyed on a UUID. It does not flow through `POST /v2/events` / `GET /v2/events`.
- **Cloud-only:** there is no local SQLite mirror of this table in `savi-core/src/store.rs`.

## Related

- [`GET /v2/settings`](../cloud-api/get-settings.md) / [`PUT /v2/settings/{key}`](../cloud-api/put-settings-key.md) — the HTTP surface over this table
- Contrast with the append-only event tables: [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md)
