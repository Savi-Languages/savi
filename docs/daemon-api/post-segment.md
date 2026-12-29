# `POST /v2/segment`

> AI context-aware segmentation of one line (resolves ambiguous boundaries like でも-conjunction vs で+も, は-topic vs 葉), falling back to rule-based tokens.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`); account identity via `X-Savi-Account` (see [Auth & posture](./README.md#auth--posture))
- **Handler:** `crates/savi-daemon/src/http/dictionary.rs::post_segment`

## Request

Path params: None. Query params: None.

JSON body (`SegmentBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | Normalized to its base subtag. An analyzer must be registered, else `400` (matches tokenize). AI segmentation runs for Japanese only; other langs return rule-based tokens. |
| `text` | string | Yes | The single line to segment. |
| `prevLines` | array of string | No (defaults `[]`) | Preceding scene lines, for AI context. |
| `nextLines` | array of string | No (defaults `[]`) | Following scene lines, for AI context. |
| `episodeId` | string \| null | No | Library episode id; if set, its full transcript is loaded and summarized into an episode gist reused for scene context. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ lang, ai, tokens, unavailable? }` — always renderable. |
| `400 Bad Request` | No analyzer registered for `lang`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Segment task join failure. |

`ai` is a boolean: `true` when the LLM segmented the line, `false` on fallback — and a fallback names its reason in `unavailable`: `noAccount` \| `accountMismatch` \| `accountUnverified` (the request's account state, see [Auth & posture](./README.md#auth--posture)) or `provider` (a verified identity was relayed; the cloud failed, or the split didn't reconcile). The shape of `tokens` depends on `ai`:

- `ai: false` — array of `AnnotatedToken` `{ text, reading?, lemma? }` (identical to `/v2/tokenize`).
- `ai: true` — array of `SegmentChunk` (`crates/savi-daemon/src/enrichment/segmentation.rs`): the `AnnotatedToken` triple plus optional context fields.

| Field | Type | Notes |
| --- | --- | --- |
| `text` | string | Exact surface substring; chunks concatenate back to the line. |
| `reading` | string \| null | Hiragana reading (omitted when absent). |
| `lemma` | string \| null | Dictionary form; drives the JMdict lookup. |
| `gloss` | string \| null | Meaning IN THIS sentence (AI only). |
| `grammar` | string \| null | Grammatical role here, e.g. `topic particle` (AI only). |

```json
{ "lang": "ja", "ai": true, "tokens": [ { "text": "でも", "reading": "でも", "lemma": "でも", "gloss": "but/however", "grammar": "conjunction" } ] }
```

## Behaviour

Runs entirely off the request thread (`spawn_blocking`). When `episodeId` is given, the daemon reads the episode's stored full transcript (`.episodes/<captureId>/subtitles.<fmt>`) and computes/reuses the cached episode gist (`.enrichment` cache). `enrichment::segment_line` then asks the **cloud AI proxy** ([`POST /v2/ai/chat`](../cloud-api/post-ai-chat.md), `fast` profile), aligns the returned chunks to the original caption, and caches the result on disk under `<library>/.segment`. Any failure — caller not signed in, cloud error, parse error, or a non-reconciling split — falls back to `merge_compounds(annotate_line(...))` with `ai:false`. No events written. **The daemon holds no AI key (SV-16):** it relays the caller's verified Supabase JWT — from the `X-Savi-Account` header (the extension) or the Authorization bearer (the desktop webview) — to the cloud, which holds the keys and runs the provider chain; a caller with no verified identity has no JWT to relay, so AI is unavailable and the line falls back with the typed reason.

The daemon first tries the exact model surfaces. If that fails, it accepts a
single Japanese character substitution in a chunk of at least five characters.
In a shorter chunk of at least two characters, the changed character must be
kana in one spelling and kanji in the other. At most one change per five
letters or digits is allowed across the line. Insertions, deletions, and
ambiguous matches fall back. Each displayed chunk uses the original caption
text and keeps its model reading and gloss. Omitted spaces and punctuation
are preserved between chunks.

## Related

- [`POST /v2/tokenize`](./post-tokenize.md) — the rule-based subset this falls back to
- [`POST /v2/explain`](./post-explain.md) — prose explanation of one word
- [`POST /v2/anki/mine`](./post-anki-mine.md) — shares the same `.enrichment` episode-gist cache
