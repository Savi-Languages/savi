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
      ],
      "context": {
        "surface": "llevaba",
        "source": "episode:Mi Show/S01E03:line:412",
        "atMs": 1785052807631
      }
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
- `context` (**optional**) is where the learner last met this word *in the form the session chose to prompt with*. Absent when the card has no encounter behind it (a word marked known via `LearningAction` never had one).
  - `surface` is the form as captured — `llevaba`, where the lemma is `llevar`. It is what the learner actually heard, and often a form the lemma never shows.
  - **The form ROTATES between sessions.** The deck keeps up to 8 distinct surfaces per lemma (most recent per surface), and the session picks one by putting the session seed and the lemma through an avalanching mix (`mix64`). The mix is load-bearing, not decoration: the seed embeds the day number, so a plain `seed ^ hash` leaves low-bit structure, and with 8 variants a card reviewed on an 8-day interval — an ordinary FSRS interval — would draw the *same* form at every review forever. So a card prompts `mía` today and `míos` tomorrow, cards rotate independently of each other, and re-fetching the same session is stable. A card that always prompts the same surface teaches that surface; rotating is what teaches that they are one word — the claim lemma-keyed scheduling is making.
  - `source` is the encounter's provenance verbatim; the server does not interpret it. **Two shapes address a line**, written by different capture paths: `episode:<libraryId>:line:<n>` (the re-listen player and the daemon's line routes) and `watch:<platformId>:<lineStartMs>` (the extension, live while watching — at that moment no library episode exists yet, so it can only name the platform id and the line's media time). `ambient:<app>` addresses none. A client that handles only the first shape shows a line on almost nothing, since watching is where most encounters come from.
  - **The line TEXT is deliberately not served here.** It lives in the episode sidecar, which the client already resolves for playback — the daemon on desktop, Drive on web (`resolveSidecar`). Storing transcript snippets server-side is a sensitivity tier of its own (hard constraint #2) and would only ever cover encounters recorded after the change; a pointer costs nothing and works across the whole history. A client that cannot resolve the source simply shows the card without a line.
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
