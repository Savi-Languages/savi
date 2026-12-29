# Table: `events`

> New here? See the [concepts primer](../README.md).

> **DEPRECATED.** The original capture log, from before the surface/lemma split. Each row stored a chunk of transcribed **text** for one heard segment. It has been replaced by [`token_encounters`](./token_encounters.md) — individual **surface** tokens that carry no readable transcript — and the daemon no longer writes here. See the [primer](../README.md) for the current model.

- **Lives in:** local SQLite (daemon) only
- **Defined in:** `crates/savi-daemon/src/store/migrations.rs` (SQLite, user_version 1)
- **Status:** **DEPRECATED** — superseded by [`token_encounters`](./token_encounters.md) (the Level-1 / Level-2 restructure, 2026-06). The table is still created by migration v1 for backward compatibility, but the current capture path no longer inserts into it.
- **Append-only / mutable:** append-only, immutable. Client-generated UUID `id`.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Client-generated UUIDv4. |
| `kind` | TEXT | no | Event kind string — only `"heard"` was ever emitted (intended to become an enum). |
| `source_app` | TEXT | yes | Capturing app, e.g. `Spotify`. |
| `lang` | TEXT | yes | Language code (often unset on this legacy stream). |
| `text` | TEXT | no | Post-transcription text of what was heard (never raw audio). A coherent transcript snippet — the reason this stream was replaced by decontextualized surface tokens. |
| `heard_at_ms` | INTEGER | no | When the segment was heard. |
| `created_at_ms` | INTEGER | no | When the row was authored. |
| `sync_status` | TEXT | no | Position in the *outbox* (the local queue of rows waiting to push to the cloud); `DEFAULT 'pending'`. |
| `sync_attempts` | INTEGER | no | How many times the outbox tried to push this row; `DEFAULT 0`. |
| `synced_at_ms` | INTEGER | yes | When the cloud acknowledged the push; NULL until synced. |

## Indexes

- `idx_events_outbox (sync_status, created_at_ms)` — served the outbox drain (`pending` rows oldest-first).

## Semantics

- **Why deprecated:** this stream carried whole transcript `text` per segment. The restructure split capture into Level-1 *surface tokens* ([`token_encounters`](./token_encounters.md), deliberately decontextualized so no coherent transcript leaves the device) plus deliberate [`learning_actions`](./learning_actions.md). Lemmatization and word state became Level-2 derivations rather than living in a single text log.
- **Status of writes:** the migration still creates the table (so old DBs open cleanly) and the legacy `insert`/`pending_for_sync`/`count_since` methods remain, but the daemon's capture path writes `token_encounters` now.
- **Idempotency / outbox:** same UUID-keyed, `pending → synced` outbox mechanics as the active tables.

## Related

- Replacement: [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md)
- Also deprecated: [`word_events`](./word_events.md)
