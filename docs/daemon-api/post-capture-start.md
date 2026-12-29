# `POST /v2/capture/start`

> Start (or resume) a capture session for an episode the extension is recording.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/capture_start.rs::post_capture_start`

## Request

Path params: None. Query params: None.

JSON body (`CaptureStartBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `episodeId` | string | Yes | Platform-stable id the extension derives (e.g. `netflix:81932329`). NOT a library id — it may contain `:` and other characters `valid_id` rejects; only the trivially-empty case is rejected. |
| `show` | string \| null | No | Scraped page metadata; sets the output `<show>/<episode>` path at finish. |
| `showId` | string \| null | No | The show's STABLE platform id, when the site exposes one — always `<platform>:<id>`. Persisted through the episode store to `GET /v2/episodes` for library grouping (display names drift with the profile's UI language). See [forms](#showid-forms) below. |
| `title` | string \| null | No | Scraped episode title. |
| `lang` | string \| null | No | Episode language. |
| `audio` | bool \| null | No | SV-18: `true` = the daemon records audio itself via its per-process browser tap; `false` = subtitles-only session. **Absent = legacy chunk mode** — a pre-SV-18 extension records tab audio and POSTs chunks, so the tap must NOT also start (double audio). |
| `browser` | string \| null | No | Browser-family hint (`chrome`, `firefox`, `edge`, `brave`, `vivaldi`, `chromium`, `safari`) narrowing the tap's process match. Unknown/absent = tap every known browser family. |
| `requirePlaybackGeneration` | bool | No | Opt in to generation checks for playback, subtitle writes, and finish requests from this start. Defaults to false. |

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ captureId, audio }`, with `playbackGeneration` when opted in. |
| `400 Bad Request` | `episodeId` empty/whitespace. Body: `{ "error": "episodeId is required" }`. |
| `401 Unauthorized` | Missing/wrong token. |
| `500 Internal Server Error` | Working-dir / manifest write failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `captureId` | string | Deterministic `safe(episodeId)` (path-unsafe chars collapse to `_`). The same `episodeId` always yields the same `captureId`, which is what makes resume work. |
| `playbackGeneration` | string | Opaque identifier for this start. Present when the daemon accepts the opt-in. Persist it and attach it to each [playback batch](./post-capture-playback-state.md), [subtitle write](./post-capture-subtitles.md), and [finish request](./post-capture-finish.md) produced by this start. |
| `audio.state` | string | `recording` (tap armed) \| `disabled` (`audio: false`) \| `unavailable` (macOS < 14.4, Windows < 10 build 20348, permission denied — see `reason`) \| `legacy` (`audio` absent). |
| `audio.reason` | string \| null | Human-readable cause when `unavailable`. |
| `audio.sourceApp` | string \| null | Bundle id(s) the tap matched, when already known. Clients should SHOW this: "recording" is otherwise unverifiable without inspecting the daemon's working directory, and "which process is it tapping?" is the first question a capture that records silence raises. |

```json
{ "captureId": "netflix_81932329", "audio": { "state": "recording", "reason": null, "sourceApp": null } }
```

## Behaviour

Arming the tap is logged (`savi: capture <id> recording audio from <sourceApp>`,
or `savi: capture <id> has NO audio — <reason>`). Before 0.51.4 the whole
capture path printed only on failure, so a session that armed and then recorded
nothing produced no output at all and could only be diagnosed by watching wav
files fail to appear.

This line and the finish outcome are always on — one apiece per capture. The
per-SEGMENT line is behind `SAVI_VERBOSE` (see
[`capture/playback-state`](./post-capture-playback-state.md)).

Delegates to `CaptureManager::start_scoped` (`crates/savi-daemon/src/capture/manager_lifecycle.rs`). The working dir `<library>/.capture/<captureId>/` is created on every path. If a session for that id is already in memory, or a `manifest.json` exists on disk from a previous daemon process, the session is RESUMED (its existing segments/subtitles kept) rather than recreated — so re-starting the same episode appends. A fresh session writes its initial `manifest.json`. Subsequent `playback-state`/`subtitles`/`finish` calls reference the returned `captureId`. No event rows written.

Since 0.44.6 every start that RESUMES (rather than creates) also increments the session's `segmentGeneration`, which namespaces incoming segment ids — the client renumbers from `s0` on every start, so without it a re-entered episode's segments collide with the previous run's. See [`playback-state`](./post-capture-playback-state.md#segment-ids-are-namespaced-per-resume-0446).

Since 0.44.4 the manifest also persists `audio` and `browser` verbatim (re-recorded on every start, including resumes, so a toggled audio-recording setting takes effect). The `AudioEngine` is in-memory only, so this is what lets [`playback-state`](./post-capture-playback-state.md) re-arm the tap for a session that outlived the daemon — without it, a restart mid-episode silently recorded nothing for the rest of the session.

### `showId` forms

The daemon stores `showId` verbatim and never parses it — the namespace exists so ids from different platforms can't collide. The extension emits:

| Form | Source | Stability |
| --- | --- | --- |
| `netflix:80209013` | the `savi-netflix-show-id` page event | Canonical; never changes. |
| `youtube:UCabcdefghijklmnopqrstuv` | `/channel/UC…` on the watch page's owner link | Canonical channel id; never changes. |
| `youtube:@JSI55` | `/@handle`, used when YouTube renders no `/channel/` href (the common case — modern watch pages expose no `meta[itemprop="channelId"]`) | Stable in practice but **user-changeable**: a renamed handle yields a new id, so later captures group separately from earlier ones. |

YouTube groups by **channel** — it has no series/episode structure, so the channel is the show. Don't confuse this with `episodeId`, which is also `youtube:`-namespaced but carries an 11-character video id (`youtube:rgl7VbmYjiU`); the two can't collide, since a show id either starts with `UC` followed by 20+ characters or starts with `@`.

`showId` is metadata only and never becomes a path component — the library path is built from `sanitize(show)`, the display name (`crates/savi-daemon/src/episode_store/library.rs::assign_library_id`), so a `:` or `@` in the id is safe.

Captures made before an id existed for their platform keep `showId: null` and are NOT backfilled; they stay grouped under their sanitized `show` folder (`Unknown Show` where none was scraped). Regrouping them is a deliberate migration, not a side effect of a later capture.

**SV-18 audio arming.** With `audio: true` the daemon starts its capture-audio engine (`crates/savi-daemon/src/capture_audio.rs`) over the per-process browser tap (`tap::hub::HubCaptureSource`, which focuses the hub on the browser family): only browser-family process audio enters the capture. On macOS the system-audio TCC prompt fires here, at session start; Windows gates loopback capture behind no prompt at all, so there is nothing to grant. One recording at a time, and **the newest explicit start wins**: a second session's `audio: true` TAKES the tap from whatever held it, rather than being refused. `capture/start` means a person just opened something to watch, which outranks a background keepalive — and after a daemon restart the incumbent is typically a session restored from disk whose extension is still sending ops, so refusing meant a freshly-opened watch page lost to a tab nobody was looking at. The displaced session loses nothing: the takeover closes its open segment and banks the audio it had. A *re-arm* from [`playback-state`](./post-capture-playback-state.md) does NOT take the tap this way — only an explicit start does. The engine writes nothing until [`playback-state`](./post-capture-playback-state.md) opens a segment.

## Related

- [`GET /v2/capture/state`](./get-capture-state.md) — which sessions the daemon still has open (it can end them on its own)
- [`POST /v2/capture/playback-state`](./post-capture-playback-state.md) — segment cuts for daemon-side recording
- [`POST /v2/capture/chunk`](./post-capture-chunk.md) — legacy extension-recorded segment bytes
- [`POST /v2/capture/subtitles`](./post-capture-subtitles.md) — attach the subtitle track
- [`POST /v2/capture/finish`](./post-capture-finish.md) — stitch, append a take, rebuild the deliverable
- [`POST /v2/episode/transcript`](./post-episode-transcript.md) — store a full track without recording
