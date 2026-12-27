# `POST /v2/gloss`

> New here? See the [concepts primer](../README.md).

> The **per-line glossing decision** (SV-40), made server-side where the lemmatizer lives: lemmatize a subtitle line's words, decide each against the learner's knowledge, and translate the survivors — one round trip per line.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/gloss.rs::post_gloss`

## Why it exists

The extension used to decide locally: fetch [`/v2/words/{lang}/proficiency`](./get-words-lang-proficiency.md) once per video bind, then gloss any content word absent from that set. **That set is keyed by lemma; the extension's key was the lowercased surface.** Every conjugation therefore missed the lookup and was labelled forever — `saber` read 100% recall on the words page while `sabía` still carried a gloss on screen, and each further encounter of `sabía` only pushed `saber` higher.

The extension cannot fix this itself: Spanish lemmatization is a ~500k-entry table plus ambiguity resolution, and a second copy would drift from savi-core. Deciding here also retires the extension's hand-generated `SPANISH_AUXILIARY_FORMS` list, which existed only to hide conjugations whose *lemma* is a function word (`estuvieron` → `estar`) — unreviewable words a surface-keyed client had no way to recognise.

## Request

Path params: none. Query params: none. JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | The learning language the line is in, e.g. `"es"`. |
| `glossLang` | string | Yes | The language to gloss **into** (the learner's known language), e.g. `"en"`. |
| `line` | string | Yes | The full subtitle line. Both the translation context and what `words` are lemmatized within. |
| `words` | string[] | No | The surfaces to decide, in display order. May be empty (answers with an empty decision set). **Absent: the server segments `line` itself** and decides every token its analyzer finds (symbols and whitespace excluded), echoing each surface once, in display order. |

**Omit `words` for a language written without spaces** (Japanese, Chinese, Thai…). The client cannot find their words: split on non-letters, `すみません、パスポートを見せてください。` is two clauses, neither of them a token, so both come back `untokenized`, and that is how scene practice's Japanese word counter sat at 0. The surfaces the server echoes are the analyzer's own tokens, so the client renders and taps exactly those (`packages/ui/src/views/chat/chatPresentation.ts::tokenize`).

The client sends only what it wants decided — it has already dropped punctuation and, for Spanish, mid-sentence capitalised words it reads as proper nouns. **Proper-noun detection stays client-side** because only the client knows where the sentence started.

```json
{
  "lang": "es",
  "glossLang": "en",
  "line": "Yo no sabía nada de eso.",
  "words": ["sabía", "nada", "eso"]
}
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "words": [...], "threshold": 0.8, "generatedAt": <ms> }` |
| `400 Bad Request` | `lang` or `glossLang` missing/blank. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `500 Internal Server Error` | Store failure. |

```json
{
  "words": [
    { "word": "sabía", "lemma": "saber", "skip": "known", "proficiency": 0.97 },
    { "word": "nada",  "lemma": "nada",  "proficiency": 0.12, "gloss": "nothing" },
    { "word": "eso",   "lemma": "eso",   "skip": "function-word" }
  ],
  "threshold": 0.8,
  "generatedAt": 1753500000000
}
```

Per-word fields — `word` is echoed verbatim so the client matches without ordering assumptions:

| Field | Notes |
| --- | --- |
| `lemma` | The dictionary form the surface resolved to. Absent when the word could not be analyzed. |
| `skip` | Why it gets no label. **Absent ⇒ gloss it.** |
| `proficiency` | Recall probability of the lemma in `[0, 1]`; `0.0` for an untracked word. Present whenever a lemma resolved, so the client can explain the decision without a second call. |
| `gloss` | The label to render. Absent when skipped, or when every translation provider failed. |

`skip` values:

| Value | Meaning |
| --- | --- |
| `known` | Proficiency ≥ `threshold`, **or** the lemma is in the `known` bucket. |
| `function-word` | Its lemma is a function word, so savi-core drops it and it can never enter review — labelling it forever would be a dead end. |
| `untokenized` | The token isn't a word of the analyzed `line`. |
| `no-analyzer` | savi has no analyzer for `lang` — a whole-request condition (unsupported or stale target language), stamped on every word (0.46.1). Formerly folded into `untokenized`, where a stale `fr` target read as per-word noise and cost half an episode of silently bare lines. |

## Behaviour

- **Two roads into Known, and either suppresses.** `known` covers *both* membership of the `known` bucket — an explicit `marked_known` tap or a mature Anki import, neither of which the FSRS deck ever sees — **and** a word the reviewer has matured, once its recall has not decayed past the threshold. Consulting proficiency alone would re-gloss every word the learner had deliberately marked known, since nothing has scheduled those (their proficiency is `0.0`).
- **Hearing a word is not knowing it.** The reviewer road requires the meaning to have been **presented** — a glossed or hover-glossed encounter carrying its label, or a graded review (`LemmaCards::meaning_presented`, the `UNKNOWN_SENSE` discriminator). A bare encounter seeds a card whose retrievability reads ~0.999 minutes later and clears *any* threshold in `(0,1)` — for any seed stability, since the forgetting curve is ~1 at t≈0. But that card records that the *form* was heard; nothing ever presented the meaning, so there is no memory whose recall the number could describe. `arreglar`, `iglesia`, `pastor`, `cortar` and `metió` all went unglossed this way, minutes after being heard for the first time.
- **Deliberately not a maturity requirement.** A first fix gated on stability ≥ 21 days and was rejected as over-glossing: a word learned last week is still learned. Once a meaning *has* been seen, the threshold does its real job — how far may recall decay before the label returns — so a word whose gloss was on screen an hour ago stays clean today, and one untouched for six months is glossed again. A learner who infers a meaning from bare exposure alone says so via the word-box graduation tap (5 distinct exposure days surface the confirm; `marked_known` is the signal) — inference is a claim only the learner can verify, so it is never automated.
- **Translation runs on the caller's own provider keys when they have any** (SV-10) — the same user-first chain as [`POST /v2/ai/chat`](./post-ai-chat.md). Resolved once per line rather than once per word: the chain is cached, but six concurrent translation tasks racing the same cache miss would be six pointless lookups.
- **The decision is independent of translation succeeding.** A provider outage yields label-less words, never silently `known` ones. `501`/`502` are deliberately *not* returned for translation failure — the decisions are still valid and the client renders plain text for a word with no label.
- **Threshold** is the roaming setting `review.glossThreshold` (default **0.8**), echoed in the response so the client no longer needs its own [`GET /v2/settings`](./get-settings.md) round trip. Values outside `(0, 1)` are ignored rather than honoured — a stored `0` would gloss nothing and a `1` would gloss everything, with no visible reason either way.
- **One call per line, not per word.** Fewer round trips than the design it replaces (one bulk proficiency fetch + one translate per unknown word), and the translator gets the full line as context for free.
- **Cost per call is a cached lookup, not a fold.** This endpoint is called once per subtitle line — roughly 900 an episode — so it reads the shared Level-2 projection (SV-26, `crates/savi-cloud/src/deck_cache.rs`) rather than replaying the event log. The projection is folded on demand per `(user, lang)`, dropped when an ingest actually stores rows, and expires after 60 s so a sibling Cloud Run instance's writes land. Retrievability is computed per request at that request's `now` — it decays continuously, so only the FSRS state beneath it is cached.
- **A cold fold survives an abandoned request.** On a cold slot that on-demand fold costs ~20 s against a remote Postgres — longer than the extension's 8 s fetch budget — so the extension's own request aborts before the fold finishes. The fold runs on a detached task rather than inline in the request future, so an abandoned request still leaves a published projection for the next caller instead of restarting the same ~20 s fold from zero. Clients should call [`POST /v2/words/{lang}/warm`](./post-words-lang-warm.md) once per video bind so the first subtitle line never has to absorb it.
- **Do not fuse this with encounter reporting.** Glossing is requested on *prefetch*, up to 10 s ahead of the playhead; an encounter must be stamped when the line is actually **shown**. Recording exposure from this endpoint would mis-stamp `occurredAtMs` — the failure that previously marked `usar` and `pañuelo` permanently Known.

## Related

- [`GET /v2/words/{lang}/proficiency`](./get-words-lang-proficiency.md) — the bulk signal this supersedes for glossing
- [`GET /v2/words/{lang}/buckets`](./get-words-lang-buckets.md) — the Known-inclusive bucket map, the second signal consulted here
- [`POST /v2/words/{lang}/warm`](./post-words-lang-warm.md) — call this once per bind so the first line here never absorbs the cold fold
- [`POST /v2/ai/translate`](./post-ai-translate.md) — the translation chain this reuses; still the seam for hover glossing, which deliberately translates words the learner *does* know
- `apps/extension/extension/src/savi/gloss.ts` — the client seam
