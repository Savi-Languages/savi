# `GET /v2/review/{lang}/session`

> New here? See the [concepts primer](../README.md).

> Assemble an **urgency-ranked review session** (SV-20, the Anki-style word reviewer): the top-N (lemma, direction) cards most in need of review, each with up to 3 sense cards (word ↔ previously-shown gloss label pairs). Scheduling is the modified-FSRS replay described in [docs/review-algorithm.md](../review-algorithm.md) — **no schedule state is stored anywhere**; every session is recomputed from the event streams.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes.rs::get_review_session`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"es"`, `"ja"`. |
| `size` (query) | int | No | Session card count (the UI slider). Clamped to `[1, 100]`; default `20`. |
| `mode` (query) | string | No | `"comprehension"` (default, target→known) or `"production"` (known→target). Anything else → `400`. |

Example: `GET /v2/review/es/session?size=20&mode=comprehension`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The assembled session (below). |
| `400 Bad Request` | Unknown `mode`. Body: `{ "error": "<message>" }`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

```json
{
  "cards": [
    {
      "lemma": "llevar",
      "direction": "comprehension",
      "urgency": 1.83,
      "senses": [
        { "senseKey": "carry", "gloss": "to carry", "generated": false, "urgency": 1.83, "retrievability": 0.41 },
        { "senseKey": "wear",  "gloss": "to wear",  "generated": false, "urgency": 0.92, "retrievability": 0.66 }
      ]
    }
  ],
  "backlogSize": 37,
  "throughputPerDay": 18.5,
  "generatedAt": 1753500000000
}
```

- `senses` is capped at **3** (the issue's "double- or triple-card"), top-3 by encounter count. Multi-sense words render as a side-by-side card row; each sense is rated separately.
- `generated: true` marks a label produced at session time by the AI translate chain because the word had **no stored gloss history** (bare-only encounters). Rating the card persists the label via the review event — the generation is self-healing. When the deployment has no AI configured, such senses (and senseless cards) are silently dropped from the session.
- `urgency` = retention benefit lost by deferring the review to the expected alternate time (`backlog/(throughput·2)` days out). Word urgency = max over its senses. See the algorithm doc for the derivation.
- Grammar words never appear (the analyzer's reportable-lemma filter drops them at replay); Spanish proper nouns are excluded by the capitalization heuristic (`>80%` uppercase-initial surfaces); Japanese proper nouns by the analyzer (`固有名詞`).

## Behaviour

Replays the user's `token_encounters` (bare/glossed/hover contexts) + `review_events` through `savi_core::review::Deck::fold`, ranks candidate words by urgency (near-ties around the size cutoff are seed-shuffled per user+day so borderline words rotate between sessions), and resolves each sense's display label from the most recent stored gloss. **Ratings do NOT post here** — the client writes a `ReviewEvent` + a paired `review_comprehension`/`review_production` `TokenEncounter` through [`POST /v2/events`](./post-events.md).

## Related

- [docs/review-algorithm.md](../review-algorithm.md) — the modified-FSRS spec this endpoint implements
- [`GET /v2/review/{lang}/overview`](./get-review-lang-overview.md) — backlog + urgency histogram (SV-22 Review page)
- [`GET /v2/words/{lang}/proficiency`](./get-words-lang-proficiency.md) — the glossing-decision by-product
- [`POST /v2/events`](./post-events.md) — where ratings (the `reviews` stream) are written
- [`review_events` table](../database/review_events.md)
