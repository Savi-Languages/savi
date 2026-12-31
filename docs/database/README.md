# Savi databases

> New here? See the [concepts primer](../README.md) for the vocabulary (Level 1/2, surface vs lemma, encounters/actions, buckets, the two backends).

Per-table reference for Savi's two stores: the daemon's **local SQLite** (`crates/savi-daemon/src/store/migrations.rs`, migrated by `PRAGMA user_version`) and the cloud's **Postgres** ([SQL migrations](../../crates/savi-cloud/migrations/), applied in order by [`PgStore::migrate`](../../crates/savi-cloud/src/store/pg/connection.rs)).

## Data model

Clients assign UUIDs to encounters and learning actions so retries are safe. The daemon tracks pending uploads in a SQLite outbox. Clients push those events to the cloud, where savi-core computes vocabulary reports.

Settings and profile updates use last-write-wins. Reading progress uses a version check to prevent stale saves.

## Tables

| Table | DB | Status | Purpose |
|---|---|---|---|
| [`schema_migrations`](./schema_migrations.md) | cloud Postgres only | active | Ledger of successfully applied cloud migrations. |
| [`episode_profiles`](./episode_profiles.md) | cloud Postgres only | active | Rebuildable episode vocabulary cache. |
| [`episode_recall`](./episode_recall.md) | cloud Postgres only | active | First view and first answers for each account and transcript revision. |
| [`word_history_forms`](./word_history_forms.md) | cloud Postgres only | active | Derived dictionary forms for personal timelines. |
| [`word_history_checks`](./word_history_checks.md) | cloud Postgres only | active | Dated prompts linked to accepted grades. |
| [`word_history_clears`](./word_history_clears.md) | cloud Postgres only | active | Per-word timeline removal boundaries. |
| [`episode_targets`](./episode_targets.md) | cloud Postgres only | active | Learner attention lists. |
| [`watch_review_actions`](./watch-review-actions.md) | cloud Postgres only | active | Append-only sentence review actions. |
| [`token_encounters`](./token_encounters.md) | both (SQLite + Postgres) | active | Passive exposures: raw words in their **surface** form as heard/read (Level 1). The high-volume synced stream. |
| [`target_mines`](./target_mines.md) | local SQLite only | active | Atomic heard-target artifact and durable export identity. |
| [`learning_actions`](./learning_actions.md) | both (SQLite + Postgres) | active | Deliberate/imported evidence about a **lemma** (flag, mine, Anki seed, mark-known). |
| [`engagement_sessions`](./engagement_sessions.md) | both (SQLite + Postgres) | active | Blocks of actively-engaged learning time, tagged by processing depth (SV-21). |
| [`chat_sessions`](./chat_sessions.md) | cloud Postgres only | active | Saved situation-practice scenes (SV-10) — metadata; the transcript lives in object storage. |
| [`show_posters`](./show_posters.md) | cloud Postgres only | active | Cached TMDB artwork lookups, shared across users (SV-22). A cache, not an event stream. |
| [`lemma_state`](./lemma_state.md) | cloud Postgres only | active | The materialised Level-2 projection, one row per lemma, plus `lemma_state_cursor` (SV-26). **A cache** — derivable from the log, safe to drop; the log wins on disagreement. |
| [Heard journal](./native_heard_journal.md) | Android SQLite | local | Device playback outbox. |
| [`review_analysis_starts`](./review-analysis-starts.md) | cloud Postgres only | draft | Track analysis starts. |
| [`review_baseline_imports`](./review-baseline-imports.md) | cloud Postgres only | draft | Track the initial vocabulary import. |
| [`review_vocabulary`](./review-vocabulary.md) | cloud Postgres only | draft | Account vocabulary evidence and forms. |
| [`review_analysis_jobs`](./review-analysis-jobs.md) | cloud Postgres only | draft | Durable analysis and compact metadata. |
| [`review_view_revision`](./review-view-revision.md) | cloud Postgres only | draft | Conditional Review response invalidation. |
| [`review_reading_sources`](./review-reading-sources.md) | cloud Postgres only | draft | Durable Reading arrival cursor. |
| [`review_content_manifests`](./review-content-manifests.md) | cloud Postgres only | draft | Revisioned complete source membership and deletion tombstones; migration 0030. |
| [`review_worker_health`](./review-worker-health.md) | cloud Postgres only | draft | Content-free, monotonic background worker heartbeat; migration 0029. |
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
| [`events_seq`](./events_seq.md) | cloud Postgres only | active | Postgres sequence shared across event tables and users. |
| [`events`](./events.md) | local SQLite only | **DEPRECATED** | Original transcript-text log; superseded by `token_encounters`, no longer written. |
| [`word_events`](./word_events.md) | local SQLite only | **DEPRECATED** | Older combined log; split into `token_encounters` + `learning_actions`. |

## Sync protocol (recap)

[`POST /v2/events`](../cloud-api/post-events.md) accepts batches and deduplicates by UUID. Clients push local events and read derived state through the [cloud API](../cloud-api/).
