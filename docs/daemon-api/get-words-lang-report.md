# `GET /v1/words/{lang}/report`

> Global word-state view for a language: the New and Word-Box buckets with exposure counts and graduation candidacy.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-server, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-server/src/lib.rs::get_words_report`

## Request

| Param | In | Type | Required | Notes |
| --- | --- | --- | --- | --- |
| `lang` | path | string | yes | Language key (e.g. `ja`). Looked up in the analyzer registry verbatim — NOT normalized in this handler, so pass the base code. |

No query params or body.

## Response

| Status | When |
| --- | --- |
| `200 OK` | Report computed (empty arrays when nothing tracked, or for an unknown language). |
| `500 Internal Server Error` | Store error. |

Body is `BucketReport` (camelCase):

| Field | Type | Notes |
| --- | --- | --- |
| `new` | array | `LemmaSummary[]` — `New` bucket (exactly one exposure). Recency-sorted (last-seen desc). |
| `wordBox` | array | `LemmaSummary[]` — seen-but-not-known. Recency-sorted. |

`Known` lemmas are excluded by definition. Each `LemmaSummary`:

| Field | Type | Notes |
| --- | --- | --- |
| `lemma` | string | Dictionary form. |
| `exposures` | number | Count of exposure events. |
| `exposureDays` | number | Distinct days with exposure events (same-day repeats count once). |
| `lastSeenMs` | number | Most recent evidence timestamp (ms). |
| `graduationCandidate` | bool | Word-box only: heard on ≥ 5 distinct days (`GRADUATION_EXPOSURE_DAYS`) → show the one-tap graduate confirm. |

## Behaviour

**Level 2 (read).** Calls `savi_core::vocab::report` under the store lock. If an analyzer is registered for `lang`, encounters are lemmatized with it (`reportable_lemmas`, first token); if NOT, the projection runs with a `|_| None` lemmatizer, so such languages contribute their `LearningAction`s only (no surface exposures) — the daemon's reality for languages without an embedded analyzer. Read-only; emits no events. Buckets are computed from the event log every call (never stored), so the report reflects the user's full history including events synced from elsewhere.

## Related

- [`GET /v1/episodes/{id}/synthesis`](get-episodes-id-synthesis.md) — the per-episode counterpart.
- [`POST /v1/events/heard`](post-events-heard.md) / [`POST /v1/events/flag`](post-events-flag.md) / [`POST /v1/words/mark-known`](post-words-mark-known.md) — the writes this report projects.
- [`../database/`](../database/) — `token_encounters` + `learning_actions` storage.
- [`README.md`](README.md) — daemon endpoint index.
