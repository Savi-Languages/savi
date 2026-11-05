# Savi databases

> New here? See the [concepts primer](../README.md) for the vocabulary (Level 1/2, surface vs lemma, encounters/actions, buckets, the `seq` cursor, the two backends).

Per-table reference for Savi's two stores: the daemon's **local SQLite** (`crates/savi-core/src/store.rs`, migrated by `PRAGMA user_version`) and the cloud's **Postgres** (`crates/savi-cloud/migrations/`, applied in filename order by `PgStore::migrate`).

## Data model in three sentences

Almost everything is an **append-only event log**: captured exposures and deliberate user actions are only ever *added*, never edited, and each row carries a **client-generated UUID** as its key — so re-sending the same event is harmless and devices never conflict (`INSERT OR IGNORE` / `ON CONFLICT (id) DO NOTHING`). Anything *derived* from those events — turning surface words into dictionary lemmas, sorting words into the New/WordBox/Known buckets, SRS schedules, streaks, synthesis (all the **Level-2** state) — is **never stored**; it is recomputed on demand by the same savi-core code on both sides (`report_over` / `classify`), so the daemon and the cloud cannot drift apart. The **cloud Postgres is the source of truth**: it stamps every event with an always-increasing `seq` number (from the shared `events_seq` counter) that orders ingest, while the daemon's per-row outbox columns are just local push bookkeeping (the client drains the outbox and pushes — there is no pull, no cursor). (The lone exception to "append-only" is settings/profile, which is *mutable* and reconciled last-write-wins.)

## Tables

| Table | DB | Status | Purpose |
|---|---|---|---|
| [`token_encounters`](./token_encounters.md) | both (SQLite + Postgres) | active | Passive exposures: raw words in their **surface** form as heard/read (Level 1). The high-volume synced stream. |
| [`target_mines`](./target_mines.md) | local SQLite only | active | Atomic heard-target artifact and durable export identity. |
| [`learning_actions`](./learning_actions.md) | both (SQLite + Postgres) | active | Deliberate/imported evidence about a **lemma** (flag, mine, Anki seed, mark-known). |
| [`engagement_sessions`](./engagement_sessions.md) | both (SQLite + Postgres) | active | Blocks of actively-engaged learning time, tagged by processing depth (SV-21). |
| [`chat_sessions`](./chat_sessions.md) | cloud Postgres only | active | Saved situation-practice scenes (SV-10) — metadata; the transcript lives in object storage. |
| [`show_posters`](./show_posters.md) | cloud Postgres only | active | Cached TMDB artwork lookups, shared across users (SV-22). A cache, not an event stream. |
| [`lemma_state`](./lemma_state.md) | cloud Postgres only | active | The materialised Level-2 projection, one row per lemma, plus `lemma_state_cursor` (SV-26). **A cache** — derivable from the log, safe to drop; the log wins on disagreement. |
| [`review_analysis_jobs`](./review-analysis-jobs.md) | cloud Postgres only | draft | Durable analysis and compact metadata. |
| [`review_view_revision`](./review-view-revision.md) | cloud Postgres only | draft | Conditional Review response invalidation. |
| [`review_reading_sources`](./review-reading-sources.md) | cloud Postgres only | draft | Durable Reading arrival cursor. |
| `review_content_manifests` | cloud Postgres only | draft | Revisioned complete source membership and deletion tombstones; migration 0030. |
| `review_worker_health` | cloud Postgres only | draft | Content-free, monotonic background worker heartbeat; migration 0029. |
| [`review_knowledge_revision`](./review-knowledge-revision.md) | cloud Postgres only | draft | Atomic invalidation version for vocabulary corrections and identity links. |
| [`review_events`](./review_events.md) | cloud Postgres only | active | SV-20 reviewer ratings (FSRS grades per word-sense-direction card); scheduling state is replayed, never stored. |
| [`reading_documents`](./reading_documents.md) | cloud Postgres only | active | Account-owned immutable Reading content with versioned mutable progress, bookmarks, archive state, and optional Drive audio reference. |
| [`settings`](./settings.md) | cloud Postgres only | active | Mutable per-user profile/settings; last-write-wins (non-event store, like `playback_positions`). |
| [`playback_positions`](./playback_positions.md) | cloud Postgres only | active | Per-episode re-listen resume points; mutable, last-write-wins like settings. |
| [`api_keys`](./api_keys.md) | cloud Postgres only | active | The user's own third-party API keys (OpenSubtitles), multiple per provider for quota rotation (SV-30). |
| [`show_simulations`](./show_simulations.md) | cloud Postgres only | active | Persisted show-selector results, one per user+lang+show+season; replaced on re-run (SV-30). Derived, not an event stream. |
| [`show_simulation_genres`](./show_simulation_genres.md) | cloud Postgres only | active | Genres of a simulated show, normalized out for filtering (SV-30). |
| [`show_simulation_gains`](./show_simulation_gains.md) | cloud Postgres only | active | One row per gained lemma of a simulation — the distribution panel's data (SV-30). |
| [`subtitle_uploads`](./subtitle_uploads.md) | cloud Postgres only | active | User-uploaded subtitle files cached per episode identity; re-runs serve them before OpenSubtitles (SV-30 follow-up). |
| [`drive_tokens`](./drive_tokens.md) | cloud Postgres only | active | Sealed Google Drive refresh token per user (audio-sync token broker; no read-back route). |
| [`drive_oauth_states`](./drive_oauth_states.md) | cloud Postgres only | active | Single-use CSRF/PKCE state for in-flight Drive OAuth dances (10-min TTL). |
| [`events_seq`](./events_seq.md) | cloud Postgres only | active | The shared `seq` counter (`SEQUENCE`) stamping both event tables for one global pull order. |
| [`events`](./events.md) | local SQLite only | **DEPRECATED** | Original transcript-text log; superseded by `token_encounters`, no longer written. |
| [`word_events`](./word_events.md) | local SQLite only | **DEPRECATED** | Older combined log; split into `token_encounters` + `learning_actions`. |

## Sync protocol (recap)

`POST /v2/events` ingests a batch idempotently on UUID; `GET /v2/events?since=<seq>` returns events with `seq > since` ordered by `seq`. See [`../cloud-api/`](../cloud-api/) for endpoint docs.
