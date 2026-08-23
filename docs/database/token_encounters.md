# Table: `token_encounters`

> New here? See the [concepts primer](../README.md).

> The raw words as they were *encountered* — each row records one word in its **surface** form (e.g. `話した`), exactly as heard or read, not yet reduced to a dictionary **lemma** (`話す`). This is the daemon's **Level 1** output: a high-volume stream of exposures, captured on the device and synced to the cloud. Lemmatizing these surfaces and counting them into word state happens later, at **Level 2** — see the [primer](../README.md).

- **Lives in:** both — local SQLite (daemon) and cloud Postgres (savi-cloud)
- **Defined in:** `crates/savi-core/src/store.rs` (SQLite, user_version 3) and `crates/savi-cloud/migrations/0001_init.sql` (Postgres)
- **Status:** active
- **Append-only / mutable:** append-only, immutable. Client-generated UUID `id`; corrections are new events, never in-place edits.

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Client-generated UUIDv4 — the idempotency key. |
| `user_id` | TEXT | no | **Cloud-only.** Owner of the event; not present locally and not part of the wire payload. |
| `seq` | BIGINT | no | **Cloud-only.** The `seq` cursor: a number the cloud stamps on each event as it arrives, always increasing, defining one global pull order. `DEFAULT nextval('events_seq')`. Not present locally. |
| `lang` | TEXT | no | BCP-47-ish code, e.g. `ja`, `es`. |
| `surface` | TEXT | no | The word exactly as captured — its **surface** form (e.g. `話した`), not the dictionary **lemma**. Reducing surface → lemma is a Level-2 step done at read time, never stored here. |
| `reading` | TEXT | yes | Optional analyzer hint captured at Level 1 (e.g. a JP reading). Never authoritative. |
| `pos` | TEXT | yes | Optional POS hint from the capture-time tokenizer (noise filtering). |
| `source` | TEXT | yes | Provenance: `ambient:<bundleId>` (always-on system-audio transcription, e.g. `ambient:com.spotify.client`), `watch:<episodeId>:<lineStartMs>` (displayed subtitle lines), or `episode:<id>:line:<n>` (re-listen playback). Heard-vs-read modality is a property of the source, not a separate kind. |
| `encounter_context` | TEXT (both) | no (default `'bare'`) | The aid situation at encounter time (SV-12/13, extended SV-20): `bare` = unaided (a retrieval opportunity), `glossed` = inline label shown unprompted (low-effort passive), `hover_glossed` = revealed on demand (an attempted retrieval + lookup), `review_comprehension` / `review_production` = the token was a reviewer flashcard interaction (deepest; cloud-authored by the UI, never daemon-captured). Heard/ambient rows and pre-gloss history are `bare`. Values mirror savi-core's `EncounterContext` (snake_case canon). SQLite migrations: `user_version` 4–5; PG: `0004_encounters_glossed.sql`. |
| `gloss` | TEXT | yes | SV-20: the translation label that was on screen for this token (glossed/hover/review contexts) — links the word to the known-language sense the user actually saw; the review scheduler keys sense pairs off it. NULL for bare encounters and all pre-SV-20 history. SQLite migration: `user_version` 6; PG: `0005_review.sql`. |
| `hover_dwell_ms` | INTEGER (SQLite) / BIGINT (PG) | yes | How long the revealed hover label stayed on screen, in ms — the **longest single continuous reveal**, not the sum of flicks (three 400ms passes are three flicks, not a 1.2s study). The clock starts when the real label replaces the `…` placeholder, so translation wait time is excluded by construction. Set only for `hover_glossed`. **NULL means no qualifying dwell is claimed**, deliberately covering three cases at once: rows written before this column existed, clients too old to measure it, and reveals the user MINED from (collection, not failed recall — the mine is its own `learning_actions` row). Level 2 reads a dwell ≥ `HOVER_LAPSE_MIN_DWELL_MS` (1000) as a partial "Again"; everything else keeps the pre-2026-08 reinforcement treatment, which is what stops the change re-reading existing history as failures. Never backfilled — a `0` here would be a measurement claim that was never made. SQLite migration: `user_version` 9; PG: `0019_hover_dwell.sql`. |
| `occurred_at_ms` | INTEGER (SQLite) / BIGINT (PG) | no | When the token was encountered (playback/heard time). |
| `created_at_ms` | INTEGER (SQLite) / BIGINT (PG) | no | When the row was authored on the client. |
| `sync_status` | TEXT | no | **Local-only.** Where this row sits in the *outbox* — the local queue of rows still waiting to be pushed to the cloud. `DEFAULT 'pending'`; flipped to `'synced'` once the cloud acknowledges it. |
| `sync_attempts` | INTEGER | no | **Local-only.** How many times the outbox has tried to push this row; `DEFAULT 0`. |
| `synced_at_ms` | INTEGER | yes | **Local-only.** When the cloud acknowledged the push; NULL until synced. |

## Indexes

- **Local SQLite**
  - `idx_token_encounters_lang (lang, occurred_at_ms)` — serves the Level-2 projection read (`EventLog::encounters`, language-scoped, time-ordered).
  - `idx_token_encounters_outbox (sync_status, created_at_ms)` — serves the outbox drain (`pending` rows oldest-first).
- **Cloud Postgres**
  - `idx_enc_user_seq (user_id, seq)` — serves the pull stream (`GET /v2/events?since=<seq>`: `user_id = $1 AND seq > $2 ORDER BY seq`).
  - `idx_enc_user_lang (user_id, lang, occurred_at_ms)` — serves the per-user, per-language Level-2 projection (`streams`).

## Semantics

- **Idempotency:** inserts are `INSERT OR IGNORE` (SQLite) / `ON CONFLICT (id) DO NOTHING` (Postgres) on the client UUID, so replaying a synced or pulled encounter is a no-op. This is what makes push/pull sync conflict-free.
- **Outbox (local only):** every locally-authored row starts `sync_status = 'pending'` and is flipped to `'synced'` (with `synced_at_ms`) once the cloud acknowledges. "Cloud off" simply means the outbox never drains — same code path as offline.
- **This is a Level-1 source stream.** It is never lemmatized at rest; the lemmas, and the word-state *buckets* a word lands in (New → WordBox → Known — see the [primer](../README.md)), are all **derived at read time** (Level 2) via savi-core's `report_over` / `classify`, identically on daemon and cloud.
- **Local ↔ cloud differences:** the cloud row adds `user_id` and the server-assigned `seq`; the local row adds the outbox columns (`sync_status`, `sync_attempts`, `synced_at_ms`). The portable wire payload (the `TokenEncounter` struct) contains neither set — it is exactly the language/surface/reading/pos/source/timestamp fields plus `id`.
- **`seq` (cloud):** assigned from the shared `events_seq` SEQUENCE on insert, giving a single global order across both event tables for the `GET /v2/events?since=<seq>` pull cursor.

## Related

- Cloud ingest: [`POST /v2/events`](../cloud-api/post-events.md)
- Cloud pull: [`GET /v2/events`](../cloud-api/get-events.md)
- Cloud Level-2 read: [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md)
- Daemon Level-2 read: [`GET /v2/words/{lang}/report`](../daemon-api/get-words-lang-report.md)
- Companion streams: [`learning_actions`](./learning_actions.md), [`review_events`](./review_events.md); ingest order: [`events_seq`](./events_seq.md)
- Reviewer replay over this stream: [docs/review-algorithm.md](../review-algorithm.md) — including how `hover_dwell_ms` turns a reveal into a partial "Again".
