# `review_events` (cloud Postgres)

> New here? See the [concepts primer](./README.md).

> The **third append-only event stream** (SV-20): one row per explicit reviewer rating — an FSRS grade for one (lemma, sense, direction) flashcard. Same contract as the other two streams: client-generated UUID primary key (idempotent ingest), server `seq` from the shared [`events_seq`](./events_seq.md), rows are **immutable** (corrections are new events). Derived scheduling state (stability/difficulty/retrievability) is **never stored** — `savi_core::review` recomputes it by replay on every read.

- **Store:** cloud Postgres (savi-cloud) — the daemon has **no** review table; ratings originate in the UI (web/desktop) and post straight to the cloud under the user's JWT.
- **Migration:** `crates/savi-cloud/migrations/0007_review.sql`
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
| `selection` | TEXT NULL | **How the reviewer chose this card** (SV-23): `urgency` = ranked to the top by the model, `exploration` = drawn uniformly by the 10% slice, `NULL` = unknown. Written by the client from the session card's `exploration` flag. Migration `0018_review_selection.sql`. |
| `occurred_at_ms` | BIGINT | When the user rated. |
| `created_at_ms` | BIGINT | Client row-creation time. |

Indexes: `idx_rev_user_seq (user_id, seq)`, `idx_rev_user_lang (user_id, lang, occurred_at_ms)`, `idx_rev_selection (user_id, lang, selection) WHERE selection IS NOT NULL`.

## Semantics

- Written ONLY through [`POST /v2/events`](../cloud-api/post-events.md) (`reviews` array, `ON CONFLICT (id) DO NOTHING`).
- Each rating is accompanied by a paired `TokenEncounter` with `encounter_context` `review_comprehension`/`review_production` (same `POST /v2/events` batch) so exposure counting sees reviewer activity. The FSRS replay **ignores** those encounters and consumes the review event itself — no double-count (see [docs/learning/review-algorithm.md](../learning/review-algorithm.md)).
- A rating whose gloss was AI-generated at session time (`generated: true` in the session response) **persists that label** — from then on it is stored gloss history for the word.

## Why `selection` exists (SV-23)

Every rating before this column was produced by a card the scheduler picked
using urgency computed from the very memory state we want to validate. That is a
closed loop: if the model wrongly believes a class of words is known it stops
asking about them, so it never gathers the evidence that would prove it wrong,
and each new fit inherits the blind spot. Waiting for more data does not help —
sampling bias does not shrink with n.

`savi_core::review::EXPLORATION_SHARE` (10%) of each session is therefore drawn
uniformly from the whole reviewable vocabulary, and this column is what makes
those ratings findable afterwards.

- **`NULL` is not `urgency`.** It means the provenance is genuinely unknown —
  true of every row written before this migration. The trainer counts them
  separately and never treats them as unbiased.
- **Recorded, not recomputed.** Eligibility is a hash of `(user ⊕ epoch-day, lemma)`,
  so it *looks* derivable after the fact — the first implementation did exactly
  that. It was replaced because a recomputation welds history to the hash and to
  the 10% constant (changing either silently re-labels the past), and because a
  session assembled at 23:58 and rated at 00:03 is evaluated under two different
  days' seeds. Selection provenance is a fact about what happened, and facts
  about what happened belong in the append-only log.
- Rotation is daily, so no lemma is permanently withheld from urgency ranking; a
  word in today's slice is ~90% likely to be an ordinary candidate tomorrow.

## Related

- [docs/learning/review-algorithm.md](../learning/review-algorithm.md) — how ratings fold into scheduling state
- [`token_encounters`](./token_encounters.md) — the encounter stream (incl. the `gloss` column + review contexts, same migration)
- [`GET /v2/review/{lang}/session`](../cloud-api/get-review-lang-session.md) — the read side
