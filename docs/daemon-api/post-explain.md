# `POST /v2/explain`

> A professor-style prose explanation of one word as used in the context of its sentence.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`); account identity via `X-Savi-Account` (see [Auth & posture](./README.md#auth--posture))
- **Handler:** `crates/savi-daemon/src/http/dictionary.rs::post_explain`

## Request

Path params: None. Query params: None.

JSON body (`ExplainBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `term` | string | Yes | Headword to explain (dictionary form, or surface). |
| `reading` | string \| null | No | Optional reading shown alongside the term in the prompt. |
| `text` | string | Yes | The sentence the word appears in (the target line). |
| `prevLines` | array of string | No (defaults `[]`) | Preceding scene lines. |
| `nextLines` | array of string | No (defaults `[]`) | Following scene lines. |
| `episodeId` | string \| null | No | Library episode id; loads + summarizes its transcript into the episode gist for scene context. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ explanation }`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Explain task join failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `explanation` | string \| null | The 3–5 sentence explanation, or `null` when the caller has no usable account identity or the cloud fails (the panel keeps the dictionary entry it already showed). |
| `unavailable` | string | Only when `explanation` is `null` — why: `noAccount` \| `accountMismatch` \| `accountUnverified` (the request's account state, see [Auth & posture](./README.md#auth--posture)) or `provider` (a verified identity was relayed and the cloud returned nothing). |

```json
{ "explanation": "Here 黙秘 marks an active refusal to speak rather than mere quiet…" }
```

```json
{ "explanation": null, "unavailable": "accountMismatch" }
```

## Behaviour

Runs off the request thread (`spawn_blocking`). Resolves the episode gist (same `.enrichment` cache as mining) when `episodeId` is set, then calls `enrichment::explain_word`, which asks the **cloud AI proxy** ([`POST /v2/ai/chat`](../cloud-api/post-ai-chat.md), `fast` profile — this fires interactively on a word tap). The result is cached on disk under `<library>/.explain`, keyed by `(term, sentence, prev, next, gist)` — a cache hit can answer even for a caller with no account identity. Returns `null` **plus a typed `unavailable` reason** (not an error) when it has nothing. No events written. **The daemon holds no AI key (SV-16):** it relays the caller's verified Supabase JWT — from the `X-Savi-Account` header (the extension) or the Authorization bearer (the desktop webview) — to the cloud, which holds the keys.

## Related

- [`POST /v2/segment`](./post-segment.md) — per-token gloss/grammar for the whole line
- [`POST /v2/tokenize`](./post-tokenize.md) — rule-based tokenization
- [`POST /v2/anki/mine`](./post-anki-mine.md) — turns the same word + line into an Anki card
