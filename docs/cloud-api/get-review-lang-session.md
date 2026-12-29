# `GET /v2/review/{lang}/session`

> New here? See the [concepts primer](../README.md).

> Assemble a **ranked review session** (SV-20, the Anki-style word reviewer; re-ranked by SV-45): the top-N (lemma, direction) cards most in need of review, each with up to 3 sense cards (word ↔ previously-shown gloss label pairs). Scheduling is the modified-FSRS replay described in [docs/learning/review-algorithm.md](../learning/review-algorithm.md) — **no schedule state is stored anywhere**; every session is recomputed from the event streams.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/review_session.rs::get_review_session`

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
      "comprehensionGain": 0.0042,
      "exploration": false,
      "senses": [
        { "senseKey": "carry", "gloss": "to carry", "generated": false, "urgency": 1.83, "comprehensionGain": 0.0042, "retrievability": 0.41 },
        { "senseKey": "wear",  "gloss": "to wear",  "generated": false, "urgency": 0.92, "comprehensionGain": 0.0011, "retrievability": 0.66 }
      ],
      "context": {
        "surface": "llevaba",
        "source": "episode:Mi Show/S01E03:line:412",
        "atMs": 1785052807631
      },
      "contexts": [
        { "surface": "llevaba", "source": "episode:Mi Show/S01E03:line:412", "atMs": 1785052807631 },
        { "surface": "llevo",   "source": "episode:Mi Show/S01E01:line:88",  "atMs": 1784900000000 },
        { "surface": "llevaba", "source": "episode:Mi Show/S01E02:line:31",  "atMs": 1784800000000 }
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
- `contexts` (**optional**) is every candidate this card can be prompted with — where the learner met the word, in each of the forms and sentences available. Absent (along with `context`) when the card has no encounter behind it (a word marked known via `LearningAction` never had one).
  - `context` is exactly `contexts[0]`, kept so a client built against the older single-context contract goes on working. New clients should read `contexts`.
  - `surface` is the form as captured — `llevaba`, where the lemma is `llevar`. It is what the learner actually heard, and often a form the lemma never shows.
  - **The entries are already in rotation order, and the client walks them by VIEW.** Successive entries are distinct forms first (every form's newest line), then second lines of each — so a card seen twice in one sitting, the normal outcome of rating *Again*, shows a different form **and** a different sentence the second time. The client indexes by how many times it has already shown the card this session and wraps; it never needs to know the ordering rule.
  - **Which form the rotation OPENS on also changes daily.** The starting form comes from putting the session seed and the lemma through an avalanching mix (`mix64`). The mix is load-bearing, not decoration: the seed embeds the day number, so a plain `seed ^ hash` leaves low-bit structure, and with 8 candidates a card reviewed on an 8-day interval — an ordinary FSRS interval — would open on the *same* form at every review forever. Cards rotate independently of each other, and re-fetching the same session is stable.
  - The deck keeps up to **8 refs per lemma, at most 3 lines per surface**, spent breadth-first so a rarely-met form keeps a line rather than being evicted for a common form's third one. Several lines per surface because most words are only ever met in ONE form — with one line each, those cards could never rotate at all. A card that always prompts the same surface teaches that surface; rotating is what teaches that they are one word — the claim lemma-keyed scheduling is making.
  - **Preferring a candidate that resolves is the CLIENT's job.** The server cannot know which sources address a retrievable line — `ambient:Spotify` names none — so it emits all of them in order and leaves the choice to whoever can actually resolve them.
  - `source` is the encounter's provenance verbatim; the server does not interpret it. **Two shapes address a line**, written by different capture paths: `episode:<libraryId>:line:<n>` (the re-listen player and the daemon's line routes) and `watch:<platformId>:<lineStartMs>` (the extension, live while watching — at that moment no library episode exists yet, so it can only name the platform id and the line's media time). `ambient:<app>` addresses none. A client that handles only the first shape shows a line on almost nothing, since watching is where most encounters come from.
  - **The line TEXT is deliberately not served here.** It lives in the episode sidecar, which the client already resolves for playback — the daemon on desktop, Drive on web (`resolveSidecar`). Storing transcript snippets server-side is a sensitivity tier of its own (hard constraint #2) and would only ever cover encounters recorded after the change; a pointer costs nothing and works across the whole history. A client that cannot resolve the source simply shows the card without a line.
- **The session can be SHORTER than `size`.** Only words that are actually due enter the ranked half, so when little is at risk you get a short session rather than filler. A client must render what it receives and not treat a short session as an error.
- `exploration` (SV-23) = this card was drawn by the **exploration slice** rather than by the ranking. These are **exempt from the due gate** — the slice samples uniformly *including* words the model is confident about, because those are the beliefs ranked selection would never test. So a session may contain the occasional already-known word (measured at ~3% of slots); that is the slice working as designed. 10% of each session (`savi_core::review::EXPLORATION_SHARE`) is sampled uniformly from the whole reviewable vocabulary — including words the model is confident about, which urgency ranking would never surface. Exploration cards sit at the END of the returned list. Clients need do nothing special with the flag; it exists so the resulting ratings can be identified as an unbiased subsample. The client must echo it back as the rating's `selection` (see [`POST /v2/events`](./post-events.md)) — that stored value, not a recomputation, is how exploration ratings are identified later. Eligibility rotates daily, so no lemma is permanently withheld from urgency ranking.
- **`comprehensionGain` is the ranking key (SV-45).** Expected comprehension gained by reviewing the card now: `p̂(word) × (E[recall at the 90-day horizon | reviewed now] − E[… | not reviewed])`, where `p̂` is the Bayesian posterior rate at which the word occurs in the learner's own material, and BOTH branches carry the passive exposure the word gets anyway. Word gain = max over its senses. Bounded and small — it is a probability times a rate, not a count of days. See the algorithm doc for the derivation and the measurements.
- `urgency` is the **legacy** SV-20 score — retention benefit lost by deferring to the expected alternate time (`backlog/(throughput·2)` days out) — **retained unchanged for compatibility and no longer used to rank anything.** It is still populated on every card and sense. A client that ignores `comprehensionGain` keeps parsing and simply receives a better-ordered session.

  It was replaced because it is measured in days of stability, so its magnitude scales with the card's stability, while the benefit it differences *increases* with wait time (that is FSRS's spacing effect). Every graded card therefore scored negative and the ranking degenerated into "smallest stability first" — which is the never-graded passive pool, refilled indefinitely by watching. On the production log, 94% of words the learner got RIGHT were never reviewed again.
- Grammar words never appear (the analyzer's reportable-lemma filter drops them at replay); Spanish proper nouns are excluded by the capitalization heuristic (`>80%` uppercase-initial surfaces); Japanese proper nouns by the analyzer (`固有名詞`).

## Behaviour

Replays the user's `token_encounters` (bare/glossed/hover contexts) + `review_events` through `savi_core::review::Deck::fold`, withholds today's exploration-eligible lemmas, drops any word whose every sense is still at or above the 0.9 retention line (Anki's due rule — the exploration slice is exempt, see below), ranks the rest by `comprehensionGain` (near-ties around the size cutoff are seed-shuffled per user+day so borderline words rotate between sessions), then fills the remaining ~10% uniformly at random from the withheld set, and resolves each sense's display label from the most recent stored gloss. **Ratings do NOT post here** — the client writes a `ReviewEvent` + a paired `review_comprehension`/`review_production` `TokenEncounter` through [`POST /v2/events`](./post-events.md).

## Related

- [docs/learning/review-algorithm.md](../learning/review-algorithm.md) — the modified-FSRS spec this endpoint implements
- [`GET /v2/review/{lang}/overview`](./get-review-lang-overview.md) — backlog + urgency histogram (SV-22 Review page)
- [`GET /v2/words/{lang}/proficiency`](./get-words-lang-proficiency.md) — the glossing-decision by-product
- [`POST /v2/events`](./post-events.md) — where ratings (the `reviews` stream) are written
- [`review_events` table](../database/review_events.md)
