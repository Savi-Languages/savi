# `POST /v2/ai/transcribe`

> New here? See the [concepts primer](../README.md).

> Speech to text for scene practice (SV-10). Raw audio bytes in, words out. The audio is never written anywhere — not by the client, not by the cloud.

- **Surface:** cloud (savi-cloud)
- **Auth:** Supabase JWT as `Authorization: Bearer <jwt>`
- **Handler:** `crates/savi-cloud/src/stt.rs::transcribe`

## Request

The **body is the audio itself** — a `MediaRecorder` blob, posted directly. Not multipart: the client has exactly one blob, so raw keeps a `multipart` dependency out of the crate and a `FormData` dance out of the client. The container rides on `Content-Type`, where it already was.

| Query | Type | Required | Notes |
| --- | --- | --- | --- |
| `lang` | string | no | The language being spoken. Providers auto-detect, but naming it measurably improves accuracy on short clips, and a scene always knows. Sent as its base subtag (`es-AR` → `es`) — providers want ISO-639-1 and reject the full tag. |

| Header | Notes |
| --- | --- |
| `Content-Type` | `audio/webm;codecs=opus` where it exists, `audio/mp4` on WebKit. Used to name the upstream file, which OpenAI sniffs — a webm clip called `clip.mp4` is rejected with an unhelpful 400. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | `{ "text": "...", "provider": "groq", "model": "whisper-large-v3-turbo" }` |
| `400 Bad Request` | Empty body. |
| `401 Unauthorized` | Missing/invalid JWT. |
| `403 Forbidden` | `code: "consent_required"`: the scene-practice disclosure is not accepted on this account (`chatConsent` at the current version). Checked before any provider is called. |
| `413 Payload Too Large` | Above 10 MB, as the structured fault `component: "cloud.stt"`, `code: "too_large"`. The route carries its own body limit; without it axum's 2 MB default answered first, in plain text. The limit itself rejects inside the body extractor, so the handler takes that rejection and answers with the fault rather than axum's plain-text 413. A minute of Opus is well under a megabyte. |
| `501 Not Implemented` | No speech provider configured on this deployment. The client hides the microphone and falls back to typing. |
| `502 Bad Gateway` | Every provider failed. `code` is the cause, classified like the chat chain's (`ai_credit_exhausted`, `ai_key_rejected`, `ai_service_unavailable` when only savi's keys failed, …), and the message keeps each provider's own words. It used to be a bare "all speech providers failed". |

## Behaviour

- **Provider order: Groq `whisper-large-v3-turbo`, then OpenAI `gpt-4o-mini-transcribe`.** Groq's key is already in the chat chain, it is the cheapest hosted Whisper, and it is by far the fastest — which matters more here than anywhere else in the feature, because transcription sits *before* the first model call of a turn rather than inside it. A transient failure (429/5xx) earns one retry; a 401/403 never does.
- **A user's own Groq or OpenAI key comes first**, like every other AI path. Only those two: the remaining chat providers do not transcribe, so a user with only an Anthropic key still uses savi's chain here.
- **Silence transcribes to `""`, not an error.** A clip with no speech in it is a real outcome; falling through to another provider would spend money to be told the same thing, and 502 would be a lie. The client leaves the composer empty.
- **The transcript lands in the composer, not in the scene.** An STT slip the learner cannot fix before sending is worse than typing the sentence themselves.

### Why this is not a violation of hard constraint #1

CLAUDE.md's constraint is about audio Savi **overhears** — the always-on ambient tap, transcribed locally by whisper, which still never leaves the device. This is audio the user **performs**: they hold a control, speak, and let go, for the one feature whose entire purpose is speaking practice. It is disclosed before the first scene and acceptance is recorded (`chatConsent`). See the scoped exemption in CLAUDE.md § Hard constraints.

Two obligations follow, and both are enforced by tests rather than by memory:

- **Nothing is persisted.** `stt.rs` imports neither `store` nor `std::fs`, so it *cannot* write audio anywhere, and `tests/stt.rs` greps for the imports that would let it.
- **No transcript is ever logged.** Log lines carry byte counts and provider names only — the observability constraint's "codes and numbers", applied to the one pipe that would otherwise be tempting. A second test walks every log statement in the module.

## Related

- [`POST /v2/ai/chat`](./post-ai-chat.md) — the same user-keys-first ordering
- [`POST /v2/api-keys`](./post-api-keys.md) — where a user stores their own Groq or OpenAI key
- [Scene practice](../learning/chat-scenes.md) — the feature this serves
