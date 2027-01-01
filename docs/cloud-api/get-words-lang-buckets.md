# `GET /v2/words/{lang}/buckets`

> New here? See the [concepts primer](../README.md).

> The **Known-inclusive** per-lemma bucket map for one language: every tracked lemma → its bucket (`new` | `word_box` | `known`). Unlike [`/report`](./get-words-lang-report.md) — which omits Known by design — this exposes Known too, so a client can decide **"gloss this word iff it is not yet Known"** (glossing, SV-13). Computed in the cloud via savi-core's `buckets_over`, the same Level-2 projection the daemon runs locally.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/routes/words.rs::get_words_buckets`

## Request

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` (path) | string | Yes | BCP-47-ish code, e.g. `"ja"`, `"es"`. Selects which language's streams to project. |
| `review` (query) | boolean | No | Include review dates. Defaults to false. |
| (body) | — | — | None |

Example: `GET /v2/words/es/buckets`

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "buckets": { "<lemma>": "new" \| "word_box" \| "known" } }`. |
| `401 Unauthorized` | Missing/invalid `Authorization: Bearer <jwt>`. Body: `{ "error": "<message>" }`. |
| `500 Internal Server Error` | Store failure. Body: `{ "error": "<message>" }`. |

- Keys are **lemmas** (dictionary form), not surface forms. **Untracked lemmas are absent** — a lemma never encountered simply has no entry, so a client should treat "absent" as not-yet-known (i.e. gloss it).
- `Bucket` values are serde snake_case, matching the shared `Bucket` enum (`crates/savi-core/src/vocab.rs`): `new` (one exposure, no explicit evidence), `word_box` (seen-but-not-known), `known` (mature Anki seed or `marked_known`).

```json
{
  "buckets": {
    "banco": "new",
    "correr": "word_box",
    "casa": "known"
  }
}
```

## Behaviour

Identical read path to [`/report`](./get-words-lang-report.md) — fetches the user's raw `TokenEncounter` + `LearningAction` streams for `{lang}` and projects them through savi-core's `buckets_over` (**the SAME Level-2 code the daemon runs locally**). The only difference from `report_over` is that `buckets_over` **keeps Known lemmas** (and returns a flat lemma→bucket map rather than the New/WordBox summary arrays). Lemmatization is per-language and computed at read time (Japanese ships an embedded analyzer; Spanish lowercases the surface today — no event migration when the analyzer improves). Buckets are **derived, never a stored column**.

## Optional review dates

`GET /v2/words/ja/buckets?review=true` returns the buckets used by personal
stats, including words promoted to Known by the scheduler. The response
adds `review.lang` and `review.dueAtMs`. The latter maps lemmas to Unix
milliseconds using the same comprehension schedule as the word list.
A missing date means there is no scheduled review for that lemma.
The extension matches words locally. No subtitle text is sent.

Omitting `review` or setting it to false keeps the original glossing
response and avoids computing review dates.

## Related

- [`GET /v2/words/{lang}/report`](./get-words-lang-report.md) — New/WordBox only (Known excluded); the report view for the words UI
- [`POST /v2/words/mark-known`](./post-words-mark-known.md) — the write that moves a lemma to `known`
- [`POST /v2/ai/translate`](./post-ai-translate.md) — the per-word (context-aware) gloss the client fetches for each not-yet-Known word
- `apps/extension/src/savi/cloud-client.ts::wordBuckets` — the extension client seam (glossing)
