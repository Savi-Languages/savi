# Table: `learning_actions`

> New here? See the [concepts primer](../README.md).

> The *deliberate* counterpart to [`token_encounters`](./token_encounters.md). Where encounters are passive exposures, each row here records a thing the user (or an import) did to a specific word: **flagged** it, **mined** it, **marked it known**, or seeded it from an **Anki** card. These already name the word by its dictionary **lemma** (e.g. `話す`), not the raw **surface** form — see the [primer](../README.md).

- **Lives in:** both — local SQLite (daemon) and cloud Postgres (savi-cloud)
- **Defined in:** `crates/savi-core/src/store.rs` (SQLite, user_version 3) and `crates/savi-cloud/migrations/0001_init.sql` (Postgres)
- **Status:** active
- **Append-only / mutable:** append-only, immutable. Client-generated UUID `id`; corrections are new events (the latest explicit evidence wins at projection time).

## Columns

| Column | Type | Null | Notes |
|---|---|---|---|
| `id` | TEXT | no | PRIMARY KEY. Client-generated UUIDv4 — the idempotency key. |
| `user_id` | TEXT | no | **Cloud-only.** Owner of the event; not present locally and not part of the wire payload. |
| `seq` | BIGINT | no | **Cloud-only.** The `seq` cursor: a number the cloud stamps on each event as it arrives, always increasing, defining one global pull order. `DEFAULT nextval('events_seq')`. Not present locally. |
| `kind` | TEXT | no | `ActionKind` string: `mined`, `flagged`, `anki_seed`, `marked_known`, `target_accepted`, `target_dismissed_known`, `target_dismissed_not_this` (snake_case, identical in JSON/SQLite/Postgres/TS mirror). |
| `lang` | TEXT | no | BCP-47-ish code, e.g. `ja`, `es`. |
| `lemma` | TEXT | no | The dictionary (**lemma**) form the user acted on — e.g. `話す`, not the surface `話した`. Stays stable even if encounters are re-lemmatized later, because the user tapped a lemma that was already displayed to them. |
| `pos` | TEXT | yes | Analyzer POS tag, kept for the synthesis noise policy and debugging. |
| `source` | TEXT | yes | Provenance, e.g. `episode:<id>:line:<n>` or `anki:<deck>`. |
| `interval_days` | INTEGER (SQLite) / BIGINT (PG) | yes | Anki card review interval in days; only meaningful for `anki_seed`. A mature card (`>= MATURE_INTERVAL_DAYS`, i.e. 21) is treated as evidence the word is **Known**; a `NULL` or younger card is evidence it's still being learned (the **WordBox** bucket). |
| `occurred_at_ms` | INTEGER (SQLite) / BIGINT (PG) | no | When the evidence happened (action time, import time). |
| `created_at_ms` | INTEGER (SQLite) / BIGINT (PG) | no | When the row was authored on the client. |
| `sync_status` | TEXT | no | **Local-only.** Where this row sits in the *outbox* — the local queue of rows still waiting to be pushed to the cloud. `DEFAULT 'pending'`; flipped to `'synced'` once the cloud acknowledges it. |
| `sync_attempts` | INTEGER | no | **Local-only.** How many times the outbox has tried to push this row; `DEFAULT 0`. |
| `synced_at_ms` | INTEGER | yes | **Local-only.** When the cloud acknowledged the push; NULL until synced. |

## Indexes

- **Local SQLite**
  - `idx_learning_actions_lemma (lang, lemma, occurred_at_ms)` — serves per-lemma evidence lookups and the Level-2 projection read.
  - `idx_learning_actions_outbox (sync_status, created_at_ms)` — serves the outbox drain (`pending` rows oldest-first).
- **Cloud Postgres**
  - `idx_act_user_seq (user_id, seq)` — serves the pull stream (`GET /v2/events?since=<seq>`: `user_id = $1 AND seq > $2 ORDER BY seq`).
  - `idx_act_user_lang (user_id, lang, occurred_at_ms)` — serves the per-user, per-language Level-2 projection (`streams`).

## Semantics

- **Idempotency:** inserts are `INSERT OR IGNORE` (SQLite) / `ON CONFLICT (id) DO NOTHING` (Postgres) on the client UUID; replaying a synced or pulled action is a no-op.
- **Outbox (local only):** identical mechanics to `token_encounters` — rows start `pending` and flip to `synced` (with `synced_at_ms`) on cloud acknowledgement. "Cloud off" = the outbox never drains.
- **What each action means for word state (decided at Level 2):** the bucket a word lands in (New → WordBox → Known — see the [primer](../README.md)) is computed from these actions. Two kinds matter: `marked_known` and a *mature* `anki_seed` are evidence the word is **Known** (it gets shielded from the "what to study" report); `flagged`, `mined`, and a *young*/suspended `anki_seed` are evidence it's still being learned (**WordBox**). An action is one or the other, never both. Passive exposures are NOT actions — those live in [`token_encounters`](./token_encounters.md).
- **This is a Level-1 source stream of deliberate evidence.** The New/WordBox/Known classification it feeds is **derived at read time** (Level 2) via `report_over`/`classify`, never stored.
- **Local ↔ cloud differences:** cloud adds `user_id` + server `seq`; local adds the outbox columns. The portable `LearningAction` struct (the wire payload) carries neither set.
- **`seq` (cloud):** assigned from the shared `events_seq` SEQUENCE so actions interleave with encounters in one global pull order.

## Related

- Cloud ingest: [`POST /v2/events`](../cloud-api/post-events.md)
- Cloud pull: [`GET /v2/events`](../cloud-api/get-events.md)
- Cloud mark-known write: [`POST /v2/words/mark-known`](../cloud-api/post-words-mark-known.md)
- Daemon mark-known write: [`POST /v2/words/mark-known`](../daemon-api/post-words-mark-known.md)
- Cloud / daemon Level-2 read: [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md)
- Companion stream: [`token_encounters`](./token_encounters.md); ingest order: [`events_seq`](./events_seq.md)

## Target feedback (#52)

Target card actions use `source = episode:{tmdb}:S{season}E{episode}`. `target_dismissed_known` has exactly the known-evidence effect of `marked_known`. `target_dismissed_not_this` suppresses the lemma only for that TMDB show and language. `target_accepted` records attention intent only (also emitted when playback starts with the card open). Acceptance and show dismissal do not create a vocabulary aggregate, exposure, FSRS review or last-seen timestamp. Projection version 6 rebuilds old projections under these rules. All actions change the event watermark, invalidating cached picks on their next read. Clients keep pending feedback in an account-bound offline queue.
