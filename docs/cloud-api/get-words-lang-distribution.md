# `GET /v2/words/{lang}/distribution`

> New here? See the [concepts primer](../README.md).

> Nation-style **lexical coverage**: how much of the commonest vocabulary the user has met, by frequency band (SV-22).

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/distribution.rs::get_words_distribution`

Deliberately **not** folded into [`/v2/words/{lang}/report`](./get-words-lang-report.md): that route is a hot path hit on every gloss decision, and merging this would force the frequency table into each of those calls for data no glosser needs.

## Request

| Path | Type | Notes |
| --- | --- | --- |
| `lang` | string | Normalized to its base subtag. |

| Query | Type | Notes |
| --- | --- | --- |
| `gainsFrom` | string | Optional, comma-separated epoch-ms instants (max 6) — see below. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `501 Not Implemented` | No analyzer, or no frequency list shipped for this language. Render as "not available for this language" — it is a fact about the deployment, not a failure. |

```json
{
  "summary": {
    "known": 574, "wordBox": 486, "new": 342, "tracked": 1402,
    "gains": [
      { "fromMs": 1753488000000, "known": 0,  "wordBox": 2,   "new": 9 },
      { "fromMs": 1752969600000, "known": 3,  "wordBox": 24,  "new": 61 },
      { "fromMs": 1750982400000, "known": 37, "wordBox": 96,  "new": 214 },
      { "fromMs": 1745798400000, "known": 88, "wordBox": 210, "new": 505 }
    ]
  },
  "bands": [
    { "band": 1, "label": "1–1000", "startRank": 0, "endRank": 1000, "total": 872, "known": 640, "wordBox": 120, "new": 40, "untracked": 72 }
  ],
  "offList": { "band": 0, "label": "off-list", "startRank": 0, "endRank": 0, "total": 31, "known": 4, "wordBox": 9, "new": 18, "untracked": 0 },
  "supersenses": [
    { "domain": "noun.person", "label": "Person", "known": 210, "wordBox": 44, "new": 12 },
    { "domain": "verb.motion", "label": "Motion", "known": 96, "wordBox": 31, "new": 8 }
  ]
}
```

| Field | Notes |
| --- | --- |
| `summary` | Headline counts for the Words tab, over the user's **whole** vocabulary — banded or not. A word too rare for the frequency list is still a word you know, and a summary that excluded it would contradict the word list beneath it. This is why `summary.known` is legitimately larger than the sum of `bands[].known`. |
| `summary.gains[]` | Words that **entered** each bucket during the window — movement, not membership. A word that was `new` at the window start and is `wordBox` now counts once, as `wordBox`; a word that has not changed bucket counts nowhere, however long it has been tracked. |
| `summary.gains[].fromMs` | The cutoff this row measures from, **echoed back verbatim** from the request. The client sent it, so the client is what maps it to a label ("Today", "7d"). |

### Request: `gainsFrom`

Optional, comma-separated epoch-ms instants (max 6). Every listed cutoff gets one row, in request order.

**The client computes these from its own local midnights**, because a local day is a calendar fact and this endpoint performs no calendar arithmetic — the same contract [`/v2/stats/engagement`](./get-stats-engagement.md) documents, and for the same reason: only the client knows the viewer's IANA zone, DST rules and offset.

The original implementation used rolling `now - days × 24h` windows on the server, and it was wrong in exactly the way that rule exists to prevent: at 23:00 a "Today" window starting `now − 24h` is mostly *yesterday*, which is what a user sees and reports as a bug. `gains_measure_from_the_cutoffs_the_client_asks_for` pins it with a word met 20 hours ago and a local midnight 6 hours ago — inside the rolling window, outside today.

A cutoff in the future is clamped to now (it would otherwise report every word as gained). Omitting the parameter falls back to rolling 24-hour multiples of 1/7/30/90 days, which is the honest default for a caller with no timezone — `curl`, or a client older than this field.

Each window is one comparison per lemma against a stored **bucket-entry instant**: the lemma moved inside the window iff it entered its current bucket at or after the cutoff. Notes on that:

- **Entry, not membership.** A word that settled into the word box 200 days ago is still there, and counting membership would report it as this week's progress — congratulating the user for standing still.
- **One bucket per word per window.** A word that was `new` at the window start and is `wordBox` now counts once, as `wordBox`. It cannot also cancel out a word that lapsed, which a signed count delta would allow.
- **The instant covers the FULL bucket rule** (explicit evidence ∪ mature), because both roads are joined before the entry is derived. An earlier version compared today's full rule against a mature-only past and counted every long-ago `marked_known` word as newly known, every window, forever.
- **Cost is O(lemmas), not O(events).** Until v0.40.0 each window replayed the entire event log at its cutoff — current state cannot answer a question about the past, so gains fetched the user's whole history on every request: 41,333 events, ~23s, uncached, twice per tab open under `<React.StrictMode>`. Transitions are now recorded during the fold that produces them ([`lemma_state`](../database/lemma_state.md), migration 0016), so any window works and none of them touch the log.

| `bands[].band` | 1-based. Band 1 is the commonest 1000 words of the source corpus. |
| `bands[].label` | The **rank** range (`"1–1000"`), which is what a band means. |
| `bands[].startRank` / `endRank` | The bin's half-open rank interval, `[startRank, endRank)`. Sent explicitly so a client can draw a histogram with ticks on the bin **edges** without re-deriving the band size — which would silently mislabel every axis the day that constant changes. `0`/`0` on `offList`, which has no place on the rank axis. |
| `bands[].total` | Distinct **reportable** lemmas the band contains — the denominator. See below: this is well under 1000 and that is correct. |
| `bands[].known` / `wordBox` / `new` | The user's lemmas in that band, by [bucket](../README.md). |
| `bands[].untracked` | Banded lemmas with no evidence yet — the room left to grow, and the reason a denominator is shown at all. |
| `offList` | Lemmas the user has met that are rarer than the shipped list reaches (proper nouns, jargon, typos). Not a band: it has no meaningful denominator. |
| `supersenses` | Semantic domains — WordNet **supersenses** — commonest first. `domain` is WordNet's lexicographer file (`noun.food`); `label` is the display form with the POS prefix stripped (`Food`). Empty for a language with no shipped map. |

## Behaviour

- **`total` is far below 1000, on purpose.** The analyzer drops function words, so `de`/`que`/`no` — the actual top of any Spanish frequency list — never enter a band. Every coverage denominator in Savi is over [reportable tokens](../README.md), so this one matches; reporting "640 of 1000" would be a lie about what was measured.
- **Buckets, the summary and every gains window come from one call to `review::bucket_standings`**, over the same shared fold the words report reads. The two screens cannot disagree about a lemma's bucket even in principle, and the chart cannot disagree with the gains row underneath it.
- **The built response is memoised against the fold it came from.** The cache key is `(user, lang, cutoffs)` and the stamp is the fold's `(folded_through_seq, folded_rows)` — so a hit is exact rather than stale-within-a-TTL, and an ingest that moves either number is a miss. Concurrent identical requests single-flight: the Words tab issues this twice at once (`<React.StrictMode>` mounts `CoverageBands` twice) and the second now waits and reuses. Callers that omit `gainsFrom` get cutoffs derived from `now`, which move every millisecond and therefore never hit the cache.
- **What counts as `known`.** Three paths, any one of which suffices:
  1. an explicit `marked_known` action;
  2. a mature Anki import (interval ≥ 21 days);
  3. **reviewer state** — every presentable sense at a stability of at least
     `review::MATURE_STABILITY_DAYS` (21).

  The third was added after a founder report that finishing a flashcard
  session left `known` at `0`: buckets classify on *explicit* evidence only, so
  ratings could never move this chart.

  Rules 2 and 3 are **the same predicate**. Anki calls a card mature at
  `interval >= 21 days`; under FSRS-4.5 at 0.9 desired retention the interval
  *is* the stability (that is what stability means), so a word earned here and
  an Anki card imported here have to clear the identical bar. They previously
  did not.
- **Not retrievability.** The first implementation used "every sense at or
  above 0.9 retrievability" — the complement of the review backlog. That is a
  *momentary* property: true immediately after any review or even one passive
  exposure, false again a day later, so a word met five minutes ago read as
  known. It answers the backlog's question ("would you recall this now"), not
  this chart's ("have you learned this"). The backlog still uses it; they are
  different questions.
- **Passive exposure does reach Known**, just slowly. `apply_implicit`
  multiplies stability by `1 + weight·(sinc − 1)`, so fractional credit still
  compounds: measured at ~14 glossed encounters spread weekly, ~28 at 3-day
  spacing, ~77 daily (`passive_exposure_reaches_maturity_slowly`). Spacing
  dominates volume, which is FSRS getting the spacing effect right rather than
  anything Savi added. Bare exposure works too and takes more. What must NOT
  happen is a handful of glances reaching the line — that is the invariant the
  chart depends on.
- **`known` is not lost to the passage of time.** Maturity, once earned, stays
  — stability rises through reinforcement and falls only on a lapse, which
  requires evidence. Nothing is mutated either way: this is a read-time
  projection, so retuning the threshold reinterprets history rather than
  rewriting it.
- **Every frequency list is filtered/reduced at runtime** by the same analyzer that lemmatizes the user's encounters. Spanish, French and German start from surface lists; Japanese's Leeds source is already lemma-ranked. Running both through the current reportability policy keeps the coverage denominator aligned with learner words. The reduction runs once per process (`OnceLock`) and production warms it on a blocking startup thread before serving traffic.
- **A lemma keeps its best (lowest) band** when several of its inflections appear at different ranks — a common verb must not look rare because one inflection is.
- **Context-free lemmatization is imprecise, harmlessly.** Banding a bare word list has no sentence to disambiguate with, so Spanish `casa` reduces to the verb `casar` rather than the noun. Both sides of the comparison run the identical reduction, so the coverage arithmetic is unaffected.
- **Domains are computed over the same bucket map as the bands**, so the two charts on the page describe one vocabulary rather than two.
- **One domain per lemma.** A polysemous lemma belongs to several synsets and therefore several domains; the build keeps the most frequent. An approximation — *banco* is both furniture and finance — but a distribution only reads if the parts sum to the whole.
- **The domain map is a committed build artifact**, unlike the frequency list. A word's domain is recoverable only from a 16 MB join of Spanish WordNet against English WordNet's lexicographer assignments, so the join runs offline (`scripts/data/build-supersenses.mjs`). The cost is the risk the frequency bands avoid: OMW's lemma spelling and our analyzer's output can disagree. Measured coverage of the commonest 3,000 content words is **88%**, and a test fails the build below 70%.
- **Frequency bands ship for Spanish, French, German and Japanese.** Spanish,
  French and German use subtitle-frequency lists; Japanese uses the Leeds
  253-million-token web-corpus lemma list. Every list is reduced through that
  language's analyzer at runtime. Semantic-domain data remains language
  specific; a missing WordNet map yields an empty `supersenses` array, not a
  missing distribution.

## Related

- [`GET /v2/words/{lang}/report`](./get-words-lang-report.md) — the New/WordBox report
- `crates/savi-core/data/FREQUENCY-*-ATTRIBUTION.md` — frequency corpora and licences
- `crates/savi-cloud/data/SUPERSENSE-ES-ATTRIBUTION.md` — WordNet sources, licences, and how the join is built
