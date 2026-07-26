# `review_events` (cloud Postgres)

> New here? See the [concepts primer](./README.md).

> The **third append-only event stream** (SV-20): one row per explicit reviewer rating — an FSRS grade for one (lemma, sense, direction) flashcard. Same contract as the other two streams: client-generated UUID primary key (idempotent ingest), server `seq` from the shared [`events_seq`](./events_seq.md), rows are **immutable** (corrections are new events). Derived scheduling state (stability/difficulty/retrievability) is **never stored** — `savi_core::review` recomputes it by replay on every read.

- **Store:** cloud Postgres (savi-cloud) — the daemon has **no** review table; ratings originate in the UI (web/desktop) and post straight to the cloud under the user's JWT.
- **Migration:** `crates/savi-cloud/migrations/0005_review.sql`
- **Rust type:** `savi_core::review::ReviewEvent`
- **TS mirror:** `packages/shared/src/index.ts::ReviewEvent`

## Columns

| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | Client-generated UUIDv4 — the idempotency key. |
| `user_id` | TEXT | Owner (Supabase user id). |
| `seq` | BIGINT | Server ordering stamp from `events_seq`. |
| `lang` | TEXT | BCP-47-ish code, e.g. `"es"`. |
| `lemma` | TEXT | Dictionary form reviewed (analyzer lemma). |
| `sense_key` | TEXT | Normalized gloss label (`savi_core::review::normalize_sense_key`: lowercase, trim, strip one leading "to/a/an/the") — keys the sense pair. |
| `gloss` | TEXT | The known-language label exactly as shown on the card (raw display form). |
| `direction` | TEXT | `comprehension` (target→known) \| `production` (known→target). |
| `rating` | SMALLINT | FSRS grade: 1=Again, 2=Hard, 3=Good, 4=Easy. |
| `occurred_at_ms` | BIGINT | When the user rated. |
| `created_at_ms` | BIGINT | Client row-creation time. |

Indexes: `idx_rev_user_seq (user_id, seq)`, `idx_rev_user_lang (user_id, lang, occurred_at_ms)`.

## Semantics

- Written ONLY through [`POST /v2/events`](../cloud-api/post-events.md) (`reviews` array, `ON CONFLICT (id) DO NOTHING`).
- Each rating is accompanied by a paired `TokenEncounter` with `encounter_context` `review_comprehension`/`review_production` (same `POST /v2/events` batch) so exposure counting sees reviewer activity. The FSRS replay **ignores** those encounters and consumes the review event itself — no double-count (see [docs/review-algorithm.md](../review-algorithm.md)).
- A rating whose gloss was AI-generated at session time (`generated: true` in the session response) **persists that label** — from then on it is stored gloss history for the word.

## Related

- [docs/review-algorithm.md](../review-algorithm.md) — how ratings fold into scheduling state
- [`token_encounters`](./token_encounters.md) — the encounter stream (incl. the `gloss` column + review contexts, same migration)
- [`GET /v2/review/{lang}/session`](../cloud-api/get-review-lang-session.md) — the read side
