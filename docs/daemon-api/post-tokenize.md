# `POST /v2/tokenize`

> Tokenize one arbitrary line into ordered tokens (surface + furigana reading + lemma) using the language's analyzer.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/dictionary.rs::post_tokenize`

## Request

Path params: None. Query params: None.

JSON body (`TokenizeBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | Yes | Language code; normalized to its base subtag (`ja-CC` → `ja`). An analyzer must be registered for it, else `400`. |
| `text` | string | Yes | The line to tokenize. Tokens concatenate back to this exact input, so the caller can compute character offsets. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ lang, tokens, rawTokens }`. |
| `400 Bad Request` | No analyzer registered for `lang`. Body: `{ "error": "<message>" }`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Tokenize task join failure. |

`tokens` is an ordered array of `AnnotatedToken` (`crates/savi-core/src/annotate.rs`):

| Field | Type | Notes |
| --- | --- | --- |
| `text` | string | Surface substring of the input. |
| `reading` | string \| null | Furigana reading (omitted when absent). |
| `lemma` | string \| null | Dictionary form (omitted when absent). |

```json
{ "lang": "ja", "tokens": [ { "text": "理事長", "reading": "りじちょう", "lemma": "理事長" } ] }
```

## Behaviour

The extension's live-subtitle hover dictionary tokenizes each on-screen subtitle this way, then maps the word under the cursor to its lemma for a JMdict lookup. Work runs off the request thread (`spawn_blocking`): `annotate_line` over the analyzer, then `dict::merge_compounds` folds over-split compounds (e.g. IPADIC's 理事 + 長 → 理事長) so a hover resolves the whole dictionary word. Read-only — no events written, no disk side effects.


**Compound merging is Japanese-only.** `dict::merge_compounds` repairs *IPADIC's* over-segmentation against *JMdict*, so since 0.47.0 it is gated on `lang == "ja"`. French and German (SV-33) reach this route now, and their tokens are returned exactly as the analyzer produced them.

## Related

- [`POST /v2/segment`](./post-segment.md) — AI context-aware superset of this endpoint
- [`POST /v2/explain`](./post-explain.md) — per-word in-context explanation
- [`GET /v2/episodes/{id}/annotated`](./get-episodes-id-annotated.md) — same tokenization applied to a whole episode with bucket coloring

Since 0.57, `rawTokens` contains the same exact-surface annotation before Japanese dictionary compound merging. Target decoration and mining use this array to match public profiles and heard encounters. Hover continues to use merged `tokens`. Both are returned by one local request and share the extension cache; no AI/network provider is involved. Older daemon responses lack rawTokens, so target decoration stays off until upgraded rather than using incompatible lemmas.
