# `GET /v2/capture/state`

> The capture sessions the daemon currently has open — the authoritative answer to "is a capture still running?", which a client's own bookkeeping cannot give.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`), or the pinned owner's Supabase JWT (header only) — the same [auth middleware](README.md#auth--posture) as every route
- **Handler:** `crates/savi-daemon/src/http/capture_start.rs::get_capture_state`

## Implementation status

The endpoint is implemented and shipped on `main`. It was added by
[`feat(daemon): GET /v2/capture/state`](https://github.com/Savi-Languages/savi/pull/23)
(`6a0c76a85`); this page documents that existing implementation for clients such
as the ASB extension.

## Request

Path params: None. Query params: None. No body.

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body `{ active }` (below). Always `200` for an authenticated caller — "nothing open" is an empty array, not an error. |
| `401 Unauthorized` | Missing/wrong token. |

| Field | Type | Notes |
| --- | --- | --- |
| `active` | array | Every open capture session. **Always an array**, empty when nothing is open. Sorted by `captureId`, so the response doesn't reshuffle between polls purely because of `HashMap` iteration order. |
| `active[].captureId` | string | The session id [`POST /v2/capture/start`](./post-capture-start.md) returned (`safe(episodeId)`) — what `playback-state` / `chunk` / `subtitles` / `finish` address the session by. |
| `active[].episodeId` | string | The **platform id** the session was started with (e.g. `netflix:81932329`), verbatim — NOT a library id. This is the id a client needs to reconcile its own record against. See [Episode IDs](README.md#episode-ids). |

```json
{ "active": [{ "captureId": "netflix_81932329", "episodeId": "netflix:81932329" }] }
```

```json
{ "active": [] }
```

## Behaviour

**Why it exists.** The daemon is the only authority on which captures are open, and before this route it was the only party that could not be asked. It ends captures **unilaterally** — the orphan sweeper reaps any session nobody is feeding — so a client's own bookkeeping is a guess that silently rots. The extension's guess rotting is what produced "a savi capture is already running" for a capture that had been finished hours earlier, unrecoverable without closing the tab. A client should treat this response, not its own record, as the truth about what is live.

**Read-only and safe to poll.** The handler takes the session-registry lock, clones the `(captureId, episodeId)` pairs (`CaptureManager::active_sessions`, `crates/savi-daemon/src/capture.rs`), and returns. It touches no disk, writes no event rows, and does **not** count as session activity — polling it never keeps an otherwise-idle session alive past the orphan sweep.

**When a session appears.** From the moment [`POST /v2/capture/start`](./post-capture-start.md) returns. Sessions restored from `<library>/.capture/*/manifest.json` when the daemon starts are in the same registry, so a capture that outlived a daemon restart is reported too.

**When a session disappears.** Two ways, and the second is the one a client cannot otherwise observe:

1. **Finished.** [`POST /v2/capture/finish`](./post-capture-finish.md) takes the session out of the registry (`CaptureManager::take`) before any stitching starts, so the session is gone from this response whether the stitch then succeeds or fails.
2. **Swept.** `crates/savi-daemon/src/http/router.rs::serve` schedules `crates/savi-daemon/src/http/capture_finish.rs::sweep_orphan_captures` every 5 minutes (`ORPHAN_SWEEP_EVERY`) and runs the same finish for any session with no activity — ops, chunks, subtitle batches, or watched-line events — for **90 minutes** (`ORPHAN_IDLE`). This only fires when the browser went away without finishing (quit/crash/sleep). A swept session that *can't* finish (empty — no subtitles, no segments) is still released from the registry, so it stops being reported either way; its working dir stays on disk for a future resume.

Both transitions are covered by `crates/savi-daemon/src/tests/capture_sessions.rs`: `capture_state_reports_open_sessions_and_forgets_finished_ones` (absent before start → present with the matching `captureId` while open → absent after finish) and `capture_state_stops_reporting_a_session_the_daemon_swept` (a session the daemon reaped on its own is no longer reported, with nobody having called finish).

A stale client that keeps sending ops for a swept session gets [`sessionGone`](./post-capture-playback-state.md) and restarts the capture; this route is how it can find out *without* sending an op first.

## Related

- [`POST /v2/capture/start`](./post-capture-start.md) — opens the sessions this route reports
- [`POST /v2/capture/finish`](./post-capture-finish.md) — closes one explicitly; also documents the orphan auto-finish
- [`POST /v2/capture/playback-state`](./post-capture-playback-state.md) — where a stale client otherwise learns its session is gone (`sessionGone`)
- [`README.md`](README.md) — daemon endpoint index
