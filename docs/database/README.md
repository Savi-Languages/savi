# Savi databases

> New here? See the [concepts primer](../README.md) for the vocabulary (Level 1/2, surface vs lemma, encounters/actions, buckets, the `seq` cursor, the two backends).

Per-table reference for Savi's two stores: the daemon's **local SQLite** (`crates/savi-core/src/store.rs`, migrated by `PRAGMA user_version`) and the cloud's **Postgres** (`crates/savi-cloud/migrations/0001_init.sql`).

## Data model in three sentences

Almost everything is an **append-only event log**: captured exposures and deliberate user actions are only ever *added*, never edited, and each row carries a **client-generated UUID** as its key — so re-sending the same event is harmless and devices never conflict (`INSERT OR IGNORE` / `ON CONFLICT (id) DO NOTHING`). Anything *derived* from those events — turning surface words into dictionary lemmas, sorting words into the New/WordBox/Known buckets, SRS schedules, streaks, synthesis (all the **Level-2** state) — is **never stored**; it is recomputed on demand by the same savi-core code on both sides (`report_over` / `classify`), so the daemon and the cloud cannot drift apart. The **cloud Postgres is the source of truth**: it stamps every event with an always-increasing `seq` number (from the shared `events_seq` counter) that gives one global order for clients to pull through, while the daemon's per-row outbox columns and its `sync_state` cursor are just local sync bookkeeping. (The lone exception to "append-only" is settings/profile, which is *mutable* and reconciled last-write-wins.)

## Tables

| Table | DB | Status | Purpose |
|---|---|---|---|
| [`token_encounters`](./token_encounters.md) | both (SQLite + Postgres) | active | Passive exposures: raw words in their **surface** form as heard/read (Level 1). The high-volume synced stream. |
| [`learning_actions`](./learning_actions.md) | both (SQLite + Postgres) | active | Deliberate/imported evidence about a **lemma** (flag, mine, Anki seed, mark-known). |
| [`sync_state`](./sync_state.md) | local SQLite only | active | One-row pull bookmark (`last_pulled_seq`): how far the daemon has read the cloud's event log. |
| [`settings`](./settings.md) | cloud Postgres only | active | Mutable per-user profile/settings; last-write-wins (the one non-event store). |
| [`events_seq`](./events_seq.md) | cloud Postgres only | active | The shared `seq` counter (`SEQUENCE`) stamping both event tables for one global pull order. |
| [`events`](./events.md) | local SQLite only | **DEPRECATED** | Original transcript-text log; superseded by `token_encounters`, no longer written. |
| [`word_events`](./word_events.md) | local SQLite only | **DEPRECATED** | Older combined log; split into `token_encounters` + `learning_actions`. |

## Sync protocol (recap)

`POST /v1/events` ingests a batch idempotently on UUID; `GET /v1/events?since=<seq>` returns events with `seq > since` ordered by `seq`. See [`../cloud-api/`](../cloud-api/) for endpoint docs.
