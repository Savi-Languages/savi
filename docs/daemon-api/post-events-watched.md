# `POST /v2/events/watched`

> Record watch-time exposure: store every reportable token in a subtitle line the user just saw as a raw Level-1 `TokenEncounter`.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/learning_events.rs::post_watched`

## Request

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | yes | Language of the line (the roaming target language, track 0). Normalized (`ja-CC` → `ja`). |
| `text` | string | yes | The subtitle line's raw text as displayed. Must not be blank. |
| `source` | string | no | Provenance, `watch:<episodeId>:<lineStartMs>` by convention (distinct from `heard`'s `episode:<id>:line:<n>`). |
| `occurredAtMs` | number | no | Client wall-clock at display time. Defaults to the daemon's clock at receipt. |
| `glossedWords` | (string \| {word, gloss})[] | no | Words of the line DISPLAYED with an inline gloss label (SV-12/13). Matching tokens (case-insensitive) store `encounterContext: "glossed"` — low-effort passive exposure. SV-20 extensions send `{word, gloss}` entries so the shown LABEL TEXT is persisted on the encounter (`gloss` column — the reviewer keys sense pairs off it); bare-string entries (pre-SV-20) still work and store no label. |
| `hoverGlossedWords` | (string \| {word, gloss, dwellMs?})[] | no | Words whose gloss the user REVEALED on demand (hover) while the line showed. Matching tokens store `"hover_glossed"` — an attempted retrieval + lookup. Same entry shapes as `glossedWords`, plus an optional `dwellMs`. The inline label wins when a word is in both lists. Everything else is `"bare"` (unaided — a retrieval opportunity). |
| ↳ `dwellMs` | number | no | How long the revealed label was on screen: the **longest single continuous reveal**, not the sum of flicks. Measured from the moment the real label replaced the placeholder, so translation latency is excluded. Negative values are dropped. **Omit it to claim no qualifying dwell** — that is how the extension reports a reveal the user MINED from, and it is also what every pre-2026-08 client sends. See [Behaviour](#behaviour). |

```json
{ "lang": "es", "text": "No quería hablar de eso", "source": "watch:netflix:81234567:84210", "occurredAtMs": 1753189200000, "glossedWords": [{ "word": "quería", "gloss": "wanted" }], "hoverGlossedWords": [{ "word": "hablar", "gloss": "to talk", "dwellMs": 1840 }] }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Encounters stored. |
| `400 Bad Request` | Blank `text`, or no analyzer registered for `lang`. |
| `500 Internal Server Error` | Store error. |

```json
{ "tokens": 4, "glossed": 1, "hoverGlossed": 1 }
```

| Field | Type | Notes |
| --- | --- | --- |
| `tokens` | number | Count of `TokenEncounter`s inserted (one per reportable token in the line). |
| `glossed` | number | How many stored with `encounterContext: "glossed"`. |
| `hoverGlossed` | number | How many stored with `"hover_glossed"`. |

Note on timing: the extension finalizes a line's event when the NEXT line starts showing (not at line start), so late-settling inline labels and hover reveals during the end-of-line hover-hold are all captured — neither the passive nor the active bucket is inflated. A reveal still on screen at finalize has its dwell closed there, which is the *only* way the hover-hold's dwell gets recorded at all: the hold pauses playback precisely so the line can be finished reading, and that reveal has no end event of its own.

**Why the dwell exists (2026-08-18).** Nobody hovers a word they can read, so a deliberate reveal is the strongest evidence the log carries that recall failed — and until this field existed the scheduler read it as *reinforcement*, pushing a hovered card's next review further out. Level 2 now folds a reveal held past `savi_core::review::HOVER_LAPSE_MIN_DWELL_MS` (1000 ms) as a partial "Again". The threshold lives at Level 2, not here: the client reports what it measured and the projection judges it, so retuning the number is a cloud deploy rather than a browser-extension release. An omitted `dwellMs` keeps a row on the pre-2026-08 treatment — which is what lets the correction ship without re-reading every accidental cursor crossing in the existing log as a failure. See [docs/learning/review-algorithm.md](../learning/review-algorithm.md).

## Behaviour

**Level 1 (write).** The sidecar-free sibling of [`POST /v2/events/heard`](post-events-heard.md): during live watching no stored episode exists yet, so the extension sends the raw line text + language and the daemon tokenizes at receipt. For each reportable token it inserts a `TokenEncounter` carrying the **surface** form (NOT a lemma — lemmatization is deferred to Level 2), plus the analyzer's `reading` and `pos` hints.

Complete exposure data is stored deliberately — even tokens whose lemmas are already `Known` — matching `heard`'s contract; the Known shield is applied by read-side projections. Re-showing a line (seek back, replay) is legitimately another exposure and is stored again under a fresh UUID. Events are append-only and immutable.

Side effect: a `watch:<episodeId>:…` source also stamps the matching open capture session's activity clock — the steady heartbeat that keeps the [orphan auto-finish](./post-capture-finish.md) away from sessions someone is actually watching (crucial for audio-less captures, which send no other steady signal).

Callers are expected to post fire-and-forget: a failed or dropped call loses only that line's exposure (the daemon is the outbox; there is no client-side retry queue by design — capture never blocks playback).

## Related

- [`POST /v2/events/heard`](post-events-heard.md) — the re-listen (stored-episode) exposure write.
- [`GET /v2/words/{lang}/report`](../cloud-api/get-words-lang-report.md) — global bucket view these feed.
- [docs/learning/review-algorithm.md](../learning/review-algorithm.md) — how gloss labels + contexts feed the SV-20 reviewer.
- [`../database/`](../database/) — `token_encounters` storage (incl. the `gloss` column).
- [`README.md`](README.md) — daemon endpoint index.
