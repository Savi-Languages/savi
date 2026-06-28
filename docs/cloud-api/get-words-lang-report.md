# `GET /v1/words/{lang}/report`

> New here? See the [concepts primer](../README.md).

> The vocabulary report for one language: the **New** and **WordBox** buckets (per-lemma word state — see the primer), computed in the cloud via savi-core's Level-2 projection (derived-from-events state; see the primer).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::get_words_report`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"ja"`, `"es"`. Selects which language's streams to project. |
| (query params) | — | — | None |
| (body) | — | — | None |

Example: `GET /v1/words/ja/report`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body is a `BucketReport`. |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

`BucketReport` (`crates/savi-core/src/vocab.rs`):

| Field | Type | Notes |
| --- | --- | --- |
| `new` | array of `LemmaSummary` | Lemmas with exactly one exposure and no explicit evidence — the **New** bucket (a first encounter). |
| `wordBox` | array of `LemmaSummary` | Seen-but-not-known: 2+ exposures, or explicit flagged/mined, or a not-yet-*mature* Anki card (`interval_days` < 21). |

Known lemmas are excluded by definition (never appear in either array).

`LemmaSummary`:

| Field | Type | Notes |
| --- | --- | --- |
| `lemma` | string | Dictionary form. |
| `exposures` | integer (u64) | Count of exposure events for this lemma. |
| `exposureDays` | integer (u64) | Distinct UTC days with an exposure — same-day repeats count once. |
| `lastSeenMs` | integer (i64) | Max `occurredAtMs` across this lemma's exposures and actions. |
| `graduationCandidate` | boolean | Word-box only: `true` when heard on ≥ 5 distinct days — surfaces a one-tap graduate confirm. |

Both arrays are sorted by `lastSeenMs` descending, with a lemma tie-break (deterministic).

```json
{
  "new": [
    { "lemma": "弊社", "exposures": 1, "exposureDays": 1, "lastSeenMs": 1718000008000, "graduationCandidate": false }
  ],
  "wordBox": [
    { "lemma": "黙秘", "exposures": 6, "exposureDays": 5, "lastSeenMs": 1718000099000, "graduationCandidate": true }
  ]
}
```

## Behaviour

Fetches the user's raw `TokenEncounter` + `LearningAction` streams for `{lang}` from the store, then projects them through savi-core's `report_over` (`crates/savi-core/src/vocab.rs`) — **the SAME Level-2 code the daemon runs locally**, so the cloud and daemon reports cannot diverge. The path deliberately mirrors the daemon's `/v1/...` so the shared UI's `ApiClient` hits either backend unchanged.

- **Lemmatization is per-language and computed at read time.** If an analyzer is registered for `{lang}` (Japanese ships embedded), each encounter's surface is lemmatized via `analyzer.reportable_lemmas(surface)` (first lemma wins). For languages **without** an analyzer, encounters contribute no exposures (`lemmatize` returns `None`); only `LearningAction`s (which are already lemma-resolved) populate the report. Because lemmas are derived, never stored, improving the analyzer re-derives them with no event mutation.
- **Bucket rule** (`classify`): latest explicit evidence wins — a `marked_known` / mature `anki_seed` after a flag shields the lemma to Known (excluded); a later flag/mine re-demotes it to WordBox. Absent explicit evidence: 0 exposures → untracked, 1 → New, 2+ → WordBox.

## Related

- [`POST /v1/words/mark-known`](./post-words-mark-known.md) — the write that moves a lemma to Known (excludes it from this report)
- [`POST /v1/events`](./post-events.md) / [`GET /v1/events`](./get-events.md) — the events this report is computed from
- `../database/token_encounters.md`, `../database/learning_actions.md` — source table docs
