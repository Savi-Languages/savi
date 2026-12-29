# `POST /v2/ambient/self-audio`

> Tell the daemon that Savi itself is making sound right now, so ambient capture records nothing at all while it lasts.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/ambient_config.rs::post_self_audio`
- **Added:** SV-40 (v0.41.0)

## Request

JSON body:

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `playing` | boolean | yes | `true` when a Savi-produced sound starts, **re-sent every ~5 s while it lasts**; `false` the moment it stops. |

```json
{ "playing": true }
```

## Response

| Status | When |
| --- | --- |
| `200 OK` | Recorded. |
| `400 Bad Request` | Malformed body (missing/non-boolean `playing`). |

```json
{ "ok": true }
```

## Behaviour

Sets (or clears) a hold: `playing: true` moves `AppState::self_audio_busy_until_ms` to `now + SELF_AUDIO_GRACE_MS` (**15 s**); `playing: false` clears it outright, so ambient resumes the instant an utterance ends rather than after the hold expires. While the hold is live, [`ambient_should_skip`](../database/engagement_sessions.md) returns true for **every** process — no encounters, no `ambient` engagement sessions, from any app.

**Why the webview has to say this.** Savi's two sound sources are invisible to the daemon. Web Speech synthesis (the reviewer speaking a card's target side) happens entirely inside the page — no request, no file, nothing observable. The re-listen player streams from [`GET /v2/episodes/{id}/audio`](get-episodes-id-audio.md), but one range request can back twenty minutes of playback, so it is not a liveness signal either.

**Why it suppresses everything, not just us.** This is the belt to the [`tap::ProcessOwner`](../database/engagement_sessions.md) suspenders. That rule excludes our own *process* — good, precise, and dependent on platform attribution that each OS answers its own way: macOS by responsible process, Windows by parent-process chain (our WebView2 host is a child of `savi.exe`). Either lookup can come back empty, and a future platform may have no answer at all. When we independently know our own audio is out loud, the safe answer does not require the tap to identify anything. The cost is deliberate: a Spanish podcast playing behind a review is not counted for those seconds — and those minutes are already credited as `flashcard` anyway.

**Why explicit start/stop AND a keepalive.** Start/stop alone wedges ambient off forever if the webview crashes or is killed mid-utterance (the `false` never arrives). A pure heartbeat alone leaves a trailing grace window after every sound. Together: precise release in the normal case, self-healing within 15 s in the abnormal one.

**Idempotent and stateless.** No counting server-side — repeated `true`s just push the deadline out, and a `false` that arrives with nothing playing is a no-op. Overlapping sounds (a card spoken while the player runs) are reference-counted **in the client** (`packages/ui/src/lib/selfAudio.ts::SelfAudioReporter`), so the daemon never sees a release while something is still audible.

Callers post fire-and-forget: the web host has no daemon at all and simply never calls this, and a failed call degrades to the ownership rule.

## Related

- [`../database/engagement_sessions.md`](../database/engagement_sessions.md) — the full ambient exclusion list this participates in.
- [`POST /v2/events/watched`](post-events-watched.md) — the other ambient hold (a browser, while the extension reports watched lines).
- [`README.md`](README.md) — daemon endpoint index.
