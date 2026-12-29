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
| `offsetUtf16` | integer | No | Start of `term` in `text`, in UTF-16 code units. |
| `reading` | string \| null | No | Optional reading shown alongside the term in the prompt. |
| `text` | string | Yes | The sentence the word appears in (the target line). |
| `prevLines` | array of string | No (defaults `[]`) | Preceding scene lines. |
| `nextLines` | array of string | No (defaults `[]`) | Following scene lines. |
| `episodeId` | string \| null | No | Library episode id; loads + summarizes its transcript into the episode gist for scene context. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ explanation }`. |
| `400 Bad Request` | The selected spelling does not match the offset. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Explain task join failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `explanation` | string \| null | The contextual explanation, if available. |
| `unavailable` | string | Only when `explanation` is `null` — why: `noAccount` \| `accountMismatch` \| `accountUnverified` (the request's account state, see [Auth & posture](./README.md#auth--posture)) or `provider` (a verified identity was relayed and the cloud returned nothing). |

```json
{ "explanation": "Here 黙秘 marks an active refusal to speak rather than mere quiet…" }
```

```json
{ "explanation": null, "unavailable": "accountMismatch" }
```

## Behaviour

Send the spelling from the subtitle and its own reading when specifying
`offsetUtf16`. For example, in `😀明日も明日` the two occurrences of `明日`
start at 2 and 5. The daemon checks the spelling before looking up episode
context or contacting a provider. Clients that omit the offset can still
send a dictionary form that differs from the subtitle.

The daemon resolves the episode gist on a worker thread and asks the
[cloud AI proxy](../cloud-api/post-ai-chat.md) for a short explanation
using the `fast` profile. It relays the verified account identity. Provider
keys stay in the cloud.

The disk cache in `<library>/.explain` uses the full prompt, including
the selected occurrence, reading, surrounding dialogue and episode gist.
The new key format ignores earlier entries. A cache hit can still supply
an answer offline. Truncated answers are never cached. When an answer is
unavailable the panel keeps its dictionary entry. No events are written.

## Related

- [`POST /v2/segment`](./post-segment.md) — per-token gloss/grammar for the whole line
- [`POST /v2/tokenize`](./post-tokenize.md) — rule-based tokenization
- [`POST /v2/anki/mine`](./post-anki-mine.md) — turns the same word + line into an Anki card
