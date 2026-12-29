# `GET /v2/words/{lang}/list`

> New here? See the [concepts primer](../README.md).

> The **browsable word list** (SV-22): one row per tracked lemma with its bucket, exposure history, proficiency and review standing — searched, filtered, sorted and **paged server-side**.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/words.rs::get_words_list`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"es"`, `"ja"`. |
| `q` | string | No | Case- and accent-insensitive **substring** match on the lemma. `voy` matches `vóy`; `ir` matches `Ir`. Blank/whitespace = no filter. |
| `bucket` | string | No | One of `new` \| `word_box` \| `known`. Absent (or `all`) returns every bucket. Unknown value → `400`. |
| `sort` | string | No | `urgent` (default) \| `proficiency` \| `recent` \| `alpha` \| `exposures`. Unknown value → `400`. Since SV-45 `urgent` orders by `comprehensionGain`, not by `urgency` — the name still means "most worth reviewing", which is what it selects. |
| `limit` | integer | No | Default `20`, clamped to `[1, 200]`. |
| `offset` | integer | No | Default `0`. |

Example: `GET /v2/words/es/list?q=voy&sort=urgent&limit=20&offset=0`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | The page (below). |
| `400 Bad Request` | Unknown `bucket` or `sort`. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

```json
{
  "words": [
    {
      "lemma": "ir",
      "bucket": "word_box",
      "exposures": 31,
      "exposureDays": 9,
      "lastSeenMs": 1753490000000,
      "proficiency": 0.42,
      "stability": 8.4,
      "difficulty": 6.1,
      "retrievability": 0.38,
      "urgency": 0.87,
      "comprehensionGain": 0.0042,
      "dueAtMs": 1753500000000
    }
  ],
  "total": 834,
  "offset": 0,
  "limit": 20,
  "generatedAt": 1753500000000
}
```

| Field | Notes |
| --- | --- |
| `words[].bucket` | `new` \| `word_box` \| `known`, with the **same read-time Known promotion** the [coverage chart](./get-words-lang-distribution.md) applies (see below). |
| `words[].exposures` / `exposureDays` | Exposure count, and distinct **UTC** days with an exposure — same-day repeats count once. |
| `words[].lastSeenMs` | Max `occurredAtMs` across the lemma's encounters and actions. |
| `words[].proficiency` | Exposure-weighted mean retrievability across the lemma's comprehension senses, in `[0, 1]`. `0.0` when there is no memory state at all. The same number [`/proficiency`](./get-words-lang-proficiency.md) serves. |
| `words[].stability` / `difficulty` / `retrievability` | The FSRS trio, all from the **governing sense** — the lowest-stability one, which is also the sense that decides Known. Reporting each from a different sense would describe a card that does not exist. `stability` is in days (what the 21-day Known line compares against), `difficulty` is 1–10 and does not decay, `retrievability` is the recall probability right now. `null` alongside a null `urgency`. |
| `words[].proficiency` vs `retrievability` | Both are recall probabilities, but `proficiency` is an exposure-weighted **mean** over all senses (what the glossing decision consumes) and `retrievability` is the **floor**. They diverge exactly when a word has one strong and one weak sense. |
| `words[].urgency` | The scheduler's urgency, or **`null`** for a word with no presentable sense. Nullable rather than `0` on purpose: *"not reviewable"* and *"not urgent"* are different facts, and the list must not imply a card exists where none does. |
| `words[].dueAtMs` | When the weakest sense decays past the `0.9` retention line — already in the past for a word in the backlog. `null` alongside a null `urgency`. |
| `total` | Rows matching the filters **before** paging. Drives "of N" and tells a staged loader whether another page exists. |

## Behaviour

Projects the user's raw `TokenEncounter` + `LearningAction` + `ReviewEvent` streams through savi-core, then joins four Level-2 views of the same events:

| Column | savi-core source |
| --- | --- |
| bucket, exposures, exposureDays, lastSeenMs | `vocab::inventory_over` |
| proficiency | `review::proficiency_map` |
| urgency, dueAtMs | `review::word_standings` |
| the Known promotion | `review::known_lemmas` |

- **`inventory_over` exists for this endpoint.** [`/report`](./get-words-lang-report.md) carries exposure history but hides Known by design; [`/buckets`](./get-words-lang-buckets.md) keeps Known but carries nothing else. A word list needs both at once, and re-deriving one from the other at the call site would fold the bucket rules a third way.
- **Urgency cannot diverge from the reviewer.** `word_standings` runs the same `assemble_session` the [session endpoint](./get-review-lang-session.md) uses — with an unbounded size, so nothing is truncated and the vicinity shuffle never fires. The list and the flashcard queue therefore always agree about which word is more urgent.
- **Known here is Anki's maturity line** — every presentable sense at a stability of at least 21 days (`MATURE_STABILITY_DAYS`), which under FSRS-4.5 at 0.9 retention is exactly Anki's `interval >= 21d` and the same bar an imported Anki card must clear. Buckets alone classify on *explicit* evidence only (`marked_known`, mature Anki seed), so without this promotion no amount of reviewing could ever move a word out of `word_box`. Deliberately **not** retrievability: that is momentary (true right after any exposure, false a day later) and answers the backlog's question rather than this one. See [the distribution endpoint](./get-words-lang-distribution.md) for the full rationale.
- **Paging is stable.** Every sort comparison falls back to the lemma, giving a total order. Without one, rows that tie on the sort key could swap between requests and a staged loader would show one row twice and another never — the property `word_list_pages_without_losing_or_repeating_a_row` pins.
- **Nulls sort last under `sort=urgent`**, never first.
- **`sort=proficiency` is weakest-first** — the list is a study tool, so the words needing work lead.
- **Server-side paging is the point.** The alternative — shipping the whole vocabulary and filtering in the browser — is a growing payload on every visit. Sorting has to move server-side with it: a client holding 20 of 5,000 rows cannot order them.
- **Cost:** the handler replays FSRS state for every lemma, the same work [`/review/{lang}/overview`](./get-review-lang-overview.md) already does on each load. No LLM calls, unlike the session endpoint — this route never generates a gloss.
- **Languages with no analyzer** return only lemmas carried by `LearningAction`s (which are already lemma-resolved); encounters contribute nothing, exactly as in `/report`.

## Related

- [`GET /v2/words/{lang}/distribution`](./get-words-lang-distribution.md) — the aggregate the list drills into
- [`GET /v2/words/{lang}/report`](./get-words-lang-report.md) — New/WordBox only, no proficiency or urgency
- [`GET /v2/review/{lang}/session`](./get-review-lang-session.md) — the reviewer's own selection, where urgency also appears
