# Table: `settings`

> New here? See the [concepts primer](../README.md).

> The one place data is *edited in place*. Everything else in Savi is an append-only event log (see the [primer](../README.md)); user profile and settings are the deliberate exception — a simple per-user key→value store. When two devices change the same setting, the most recent write wins (**last-write-wins**), rather than the conflict-free event merge the rest of the system uses.

- **Lives in:** cloud Postgres (savi-cloud) only
- **Defined in:** `crates/savi-cloud/migrations/0001_init.sql`; restructured by `0003_settings_kv.sql`
- **Status:** active
- **Append-only / mutable:** **mutable** — the one deliberate exception to the append-only event model. Settings/profile are the "mutable bits" that are reconciled last-write-wins (LWW), not modeled as an event log.

## Columns

Since `0003_settings_kv.sql` (SV-16) **no raw JSON is persisted**: a setting value is decomposed into one row per scalar leaf. `key` is the flattened dotted path (e.g. `audioSync.enabled`), `value` the scalar as text, `value_type` its JSON type. The store reassembles the leaves of a top-level key back into the nested value on read, so the `/v2/settings` HTTP contract is unchanged.

| Column | Type | Null | Notes |
|---|---|---|---|
| `user_id` | TEXT | no | Part of the composite PRIMARY KEY `(user_id, key)`. Owner of the setting. |
| `key` | TEXT | no | Part of the composite PRIMARY KEY `(user_id, key)`. The flattened dotted **leaf** path — a scalar setting keys exactly its name; an object's fields key `name.field…`. |
| `value` | TEXT | no | The leaf's scalar value as text (no quotes; `""` for null). |
| `value_type` | TEXT | no | The JSON type of the scalar: `bool` / `number` / `string` / `null`. |
| `version` | BIGINT | no | LWW version counter; all leaves of one top-level key share it (written atomically). |
| `updated_at_ms` | BIGINT | no | Last write time; the LWW tiebreaker. Shared across a top-level key's leaves. |

## Indexes

The composite PRIMARY KEY `(user_id, key)` provides the only index — sufficient for the per-user point reads/writes this table sees.

## Semantics

- **Decomposition (`flatten`/`reassemble`, `crates/savi-cloud/src/store.rs`):** on write a value is flattened into typed scalar leaves (objects recurse with dotted keys; arrays are rejected — settings are objects of scalars); on read the leaves of each top-level key reassemble into the original nested value. The `SettingRow` wire shape (`value`, `version`, `updatedAtMs`) is unchanged.
- **Last-write-wins (top-key-level, atomic):** a `PUT /v2/settings/{key}` replaces **all** of that key's leaves atomically, and applies iff its `updated_at_ms >=` the newest stored leaf's (ties accept); `version` bumps on each accepted write. A stale write is rejected whole (no partial leaves). This is the explicitly-chosen strategy for mutable data, deliberately separate from the conflict-free append-only event log — see CLAUDE.md ("Mutable bits (settings/profile) are last-write-wins").
- **Not an event stream:** no `id`/`seq`, not part of the `events_seq`-ordered pull, and not idempotency-keyed on a UUID. It does not flow through `POST /v2/events` / `GET /v2/events`.
- **Cloud-only:** there is no local SQLite mirror of this table. The in-memory store (`InMemoryStore`) stores the same leaf shape so dev/tests match Postgres.

## Migration

`0003_settings_kv.sql` is idempotent (guarded on the old `value JSONB` column still existing): it adds the typed columns, expands each existing JSONB **object** row into leaf rows (one-level `jsonb_each` — the only live setting, `audioSync`, is a flat object of scalars), fills any scalar rows, drops the JSONB column, and renames. Re-runs are a no-op.

## Related

- [`GET /v2/settings`](../cloud-api/get-settings.md) / [`PUT /v2/settings/{key}`](../cloud-api/put-settings-key.md) — the HTTP surface over this table
- Contrast with the append-only event tables: [`token_encounters`](./token_encounters.md), [`learning_actions`](./learning_actions.md)

Target settings: `saviTargetsCard` (boolean, default true) controls the extension pre-watch card; `saviAutoMineToAnki` (boolean, default false) independently opts into automatic Anki export. Settings UI uses the winning LWW response. Extension reads them when preparing each episode; the daemon rechecks export opt-in at mining time. Per-source `mediaIdentity.<hash>` records allow manual episode corrections; the extension accepts platform and filesystem-safe capture ID aliases used by the player.
