# `POST /v2/capture/playback-state`

> Segment cuts (media time + rate) from the extension, slicing the daemon's own tap recording — the SV-18 replacement for the webm chunk stream.

> New here? See the [concepts primer](../README.md).

- **Surface:** daemon (savi-daemon, localhost)
- **Auth:** daemon bearer token (`Authorization: Bearer <token>` or `?token=`)
- **Handler:** `crates/savi-daemon/src/http/capture_playback.rs::post_capture_playback_state`

## Request

JSON body (`PlaybackStateBody`):

| Field | Type | Required | Notes |
| --- | --- | --- | --- |
| `captureId` | string | Yes | From [`capture/start`](./post-capture-start.md). |
| `playbackGeneration` | string | When opted in | Value returned by the start that issued this batch. Keep this value fixed through retries and worker restarts. |
| `seq` | number | Yes | Strictly-increasing per-capture batch counter (the extension persists it across service-worker restarts). Guards HTTP reordering/retries: a batch with `seq <= last applied` is dropped WHOLE. |
| `ops` | array | Yes | The extension's `SaviSegmentOp` wire shape, verbatim: `{"op": "segment-start", "segment": {"segmentId", "mediaTimeMs", "rate"}}` \| `{"op": "segment-end"}`. |

```json
{
  "captureId": "netflix_81932329",
  "seq": 7,
  "ops": [
    { "op": "segment-start", "segment": { "segmentId": "s3", "mediaTimeMs": 812400, "rate": 1.25 } },
    { "op": "segment-end" }
  ]
}
```

## Response

| Status | Meaning |
| --- | --- |
| `200 OK` | Body below — including accepted-but-stale, audio-off no-ops, and unknown sessions (`sessionGone`). |
| `401 Unauthorized` | Missing/wrong token. |
| `409 Conflict` | The request identifies a different account from the live capture owner. |
| `500 Internal Server Error` | Manifest write failure. |

| Field | Type | Notes |
| --- | --- | --- |
| `ok` | bool | False when the sequence or generation was stale, or the session is gone. |
| `staleSeq` | bool | True when dropped for `seq <= last`. |
| `staleGeneration` | bool | True when the generation differs or is missing for a capture that opted in. The batch has no effect on the tap, manifest, or sequence cursor. |
| `lastSeq` | number | **0.86.10.** The engine's last accepted sequence, captured atomically with this batch's accept/reject decision. Absent for audio-off, generation rejection, missing sessions and older daemons. A stale client can reserve a cursor above this value without resetting the engine or deleting audio. Clients must validate it as a nonnegative safe integer and bound recovery attempts. |
| `sessionGone` | bool | The daemon no longer knows this session (orphan-sweep auto-finish after ~90 min idle, or a daemon restart). Not an error: the extension clears its bookkeeping and restarts the capture — the new take merges with whatever was already finished. |
| `audio` | string | `recording` (tap live) \| `idle` (engine thread stopped — watchdog) \| `off` (audio was never armed for this session: disabled/legacy/unavailable). |
| `audioRequested` | bool | **New.** Whether this session asked to record (`capture/start` with `audio: true`). Only meaningful alongside `audio: "off"`, where it separates the two cases that string cannot: `false` = a subtitles-only session, working as intended; `true` = **the daemon is discarding every segment op while the client believes it is recording**. The daemon also reports that case once per session through the warning channel (`audio_requested_but_off`) — see Behaviour. Absent on daemons older than 0.51.4. |
| `openSegment` | string \| null | **0.44.4.** The `segmentId` the recorder actually has open; `null` when nothing is. Absent on the `sessionGone` / `audio: "off"` early returns, and on any daemon older than 0.44.4 — clients MUST treat absent as "no information" rather than as `null`. See below. |

## Behaviour

Verified writes must match the live capture's account and sync server. A token refresh for the same account keeps ownership. If an offline or LAN-only write arrives without verified ownership, the capture can continue locally and becomes ineligible for automatic Drive sync.

**When `audio` is `off`.** The ops are accepted as a no-op — deliberately, so
the extension's send loop needs no special-casing and no phantom segments enter
the manifest. That is the right outcome for a subtitles-only session and a
failure for one that asked to record: every segment op for the rest of the
episode is discarded here while the extension goes on showing "capturing
episode", and the session finishes with subtitles only. Until 0.51.4 both cases
returned an identical `{ok: true, audio: "off"}` and said nothing else — a
whole watched episode could reach no take at all, with the only trace a working
directory that finished empty. The daemon now answers `audioRequested` and, the
first time it happens in a session, emits an `audio_requested_but_off` warning
(stderr + the analytics relay). **Once** per session: this route is posted
continuously while watching, and `report_warning` is deliberately un-rate-limited
because its other callers fire once per finished capture. A fresh
`capture/start` clears the flag, so a later session for the same episode is
heard again.

Each opened segment is logged only when `SAVI_VERBOSE` is set (any value but
`0`/`false`/empty) — a few dozen lines an episode, indispensable while proving
the tap records at all and noise once it does. The once-per-capture lines
([`capture/start`](./post-capture-start.md) arming, [`capture/finish`](./post-capture-finish.md)
outcome) are always on, so the default log still answers whether a capture
worked.

Each accepted `segment-start` registers a segment in the session manifest (`CaptureManager::prepare_playback` — the daemon-owned analog of `chunk`'s first-chunk branch; idempotent on `segmentId` **within one run**, see the generation note below) and tells the capture-audio engine to route tap samples into that file; `segment-end` closes it. A `segment-start` implicitly closes any open segment, so a lost `segment-end` self-heals. Samples arriving with no open segment are dropped immediately — pause/seek gaps never enter the audio, and memory stays bounded across multi-hour sessions.

The engine's 10-minute inactivity watchdog stops the tap when nothing is open (user paused and walked away); this route **re-arms** it (seq state preserved) when ops resume. Since 0.44.4 the re-arm asks the SESSION, not the engine — `CaptureManager::audio_hint` answers from the audio intent + browser hint persisted in `manifest.json` at [`capture/start`](./post-capture-start.md) — so it also covers a session whose recorder died with a previous daemon process (see below). Sessions whose audio was never armed (`audio: false` / legacy / unavailable at start) accept ops as a no-op (`audio: "off"`) so the extension's send loop needs no special-casing.

The re-arm fires only when the tap is genuinely **idle** — not merely when *this* session is not the one recording. The two are different, and conflating them was a bug: `AudioEngine::status(id)` reports "not recording" both when nothing is recording and when a DIFFERENT capture is, so every still-chattering session used to attempt a takeover on every keepalive, several a minute. Whoever spoke first won, which after a daemon restart is usually a tab from the previous session rather than the episode being watched now. Taking the tap is what an explicit [`capture/start`](./post-capture-start.md) is for; a keepalive is not, and a session that finds the tap busy elsewhere reports `audio: "off"` as it would for any other unarmed session.

The tap hears the browser's (possibly rate-shifted) output in wall-clock time exactly as the old tab-capture MediaRecorder did, so the downstream first-listen-wins stitch and `atempo(1/rate)` tempo correction are unchanged. Wav and legacy webm segments coexist in one session.

## Related

- [`POST /v2/capture/start`](./post-capture-start.md) — arms the recording (`audio: true`)
- [`POST /v2/capture/chunk`](./post-capture-chunk.md) — the legacy extension-recorded path this replaces
- [`POST /v2/capture/finish`](./post-capture-finish.md) — stitch and store

## Boundary ops are retried, and why that matters (0.32.2)

The extension now retries delivery of segment-start/segment-end ops instead of
firing and forgetting.

These are **not advisory**. A dropped `segment-end` is not a hint the stitcher
can paper over, because nothing else tells the daemon that playback stopped:

- this route carries no `playing` flag — only ops;
- the recorder's inactivity watchdog fires only when **no segment is open**, so
  an abandoned open segment records indefinitely;
- a take's coverage is `media_start + audio_ms * rate`, so that silence is
  then claimed as *covered audio*.

One real episode ended up **48% digital silence**, with 229 of its 469 lines
promising audio that did not exist. MV3 suspends the extension's service worker
routinely and `sendMessage` rejects while it tears down — which is exactly when
a pause op is likely to be sent.

The sequence check drops re-sent batches. Segment registration is idempotent
on `segmentId`, and an end with nothing open is a no-op.

**Still true, and worth fixing separately:** the daemon cannot self-heal an
abandoned segment. It has no liveness signal for an open one, and closing it
unilaterally would truncate legitimately long continuous playback. A rolling
segment cap (close and immediately reopen a continuation) is the shape that
would fix it without losing audio.

## The open segment is re-asserted every 5 s (0.33.0)

Retrying delivery narrows the window for a lost op; it cannot recover from one
that was already lost. After a dropped `segment-start` the segmenter has no
reason to emit anything further until the next pause or seek — so **continuous
watching goes unrecorded indefinitely**, and after `WATCHDOG` (10 min) with
nothing open the tap stops altogether.

Measured on a real 42-minute episode: two independently finished takes, one
minute apart, each missing the SAME contiguous ~20.4 minutes starting at
~13:00. Coverage 44% and 36%.

The extension now repeats the currently-open segment on `timeupdate`,
throttled to one op every 5 seconds. The daemon treats a `Begin` for the
segment it already has open as a **no-op**, so the keepalive cannot close or
truncate the wav — without that, the safety net would shred a capture into
5-second files. A `Begin` for a *different* segment still implicitly closes the
previous one, which is how a lost `segment-end` self-heals.

This bounds the cost of any single dropped op to about 5 seconds.

## Liveness: an abandoned segment is closed (0.33.0)

The keepalive gives the daemon something it never had — a way to tell a client
that is still watching from one that has gone. If an open segment hears nothing
for **60 s**, the recorder closes it.

Without this the tap records into the abandoned segment until the session is
finished, and `media_start + audio_ms * rate` claims all of it as covered
audio. That is how an episode reached 48% digital silence.

**Armed adaptively.** The timeout applies only after a client has repeated its
open segment at least once, proving it speaks the keepalive protocol. An older
extension paired with a newer daemon therefore keeps its previous behaviour
rather than having every capture chopped a minute in — version skew here would
be worse than the bug.

## A session that outlives the daemon is re-armed (0.44.4)

`CaptureManager::reload()` restores in-flight sessions from
`.capture/*/manifest.json` at startup, but the `AudioEngine` is in-memory and
comes back empty. This route then had to tell "audio was never armed for this
session" from "audio was armed by a daemon that is gone" — and could not, because
it asked the engine, which only answers for captures it already tracks.

So a resumed session took the never-armed branch and reported `audio: "off"`
**for the rest of the episode**: `is_active()` was true (so no `sessionGone`, so
the extension never restarted), the tap was never re-armed, and every later op
was a silent no-op while the extension went on showing "recording". Everything
watched after the restart reached no take at all.

The audio intent (`audio: true`) and browser hint are now persisted in the
session manifest at `capture/start`, and the re-arm consults those. The engine no
longer keeps a browser hint of its own — one answer to "should this be
recording, and off what?", in the place that survives a restart.

## A closed segment is never re-opened (0.44.4)

The recorder refuses starts for retired segment ids and initializes only a
missing or empty WAV. The file also protects banked audio after a daemon
restart or tap takeover, when the previous recorder's retired set is gone.
To resume recording, the client starts a fresh segment at the current playhead.

## `openSegment`: the client can see what is really being recorded (0.44.4)

Refusing the re-open protects the audio but leaves the client asserting a dead
segment, with nothing recorded until its next pause or seek. The same is true
after any close it did not initiate. The client had no way to find out.

The response now names the segment the recorder actually has open. On a
mismatch the client `recut`s: ends its segment and starts a fresh one, with a
new id, stamped at the **live playhead** — the one thing that can resume
recording, and at the right position. Recovery takes one keepalive (~5 s)
instead of an unbounded wait.

Three things this deliberately does NOT do:

- **`null` ≠ absent.** A daemon that never learned the field omits it. A client
  reading that as "nothing is open" would re-anchor on every keepalive and shred
  the capture into fragments — the failure mode the 0.33.0 keepalive nearly
  caused. `@savi/extension` parses absent → `undefined` and acts on neither
  that nor `audio !== "recording"`.
- **Boundary batches are not judged.** The engine consumes commands on its own
  thread, so this field can lag the batch that opened a segment. The client
  evaluates it only for keepalives — a segment it asserted seconds ago, whose
  state is long settled.
- **Re-anchoring is throttled** to one per re-assert interval, so a persistent
  mismatch costs one recut per 5 s rather than one per `timeupdate`.

Independently, the extension caps a segment at **5 minutes of media time** and
re-anchors. That bounds what any *undetected* divergence can cost, and stops
`media_start + audio_ms * rate` extrapolating across a 40-minute segment.

## Segment ids are namespaced per resume (0.44.6)

The client builds a fresh segmenter on every [`capture/start`](./post-capture-start.md),
numbering from `s0`. The captureId is deterministic, so re-entering an episode
**resumes the same session** — and segment registration is idempotent on
`segmentId`, so the new run's `s0` used to *be* the old run's `s0`: same wav
file (truncated away by `WavWriter::create`) and, worse, the old run's
`mediaTimeMs`.

Observed on a real 47-minute episode watched in two sittings with a Netflix
back-out in the middle: 11 minutes of the second sitting were filed under the
first sitting's timestamps — audio that did not belong there, over minutes
already covered — and the 15 minutes actually watched (18:42 → 33:42) were
covered by nothing at all.

The session now carries a `segmentGeneration`, incremented by every `start`
that resumes rather than creates. `CaptureManager` maps the client's id to
`g<N>-<segmentId>` (generation 0 is verbatim, so fresh captures and every
manifest written before this are unchanged). The mapping lives in the manager,
not the routes, so a caller cannot forget it.

**The reply still speaks the client's numbering.** `openSegment` is translated
back before it is sent: the client compares it against its own `segmentId`, so
answering `g1-s0` to a client that said `s0` would read as a permanent
mismatch — it would re-anchor, mismatch again, and shred the capture into
fragments. There is a test that fails on exactly that leak.

Applies to [`capture/chunk`](./post-capture-chunk.md) too, which has the same
collision on its append path.

## Bind batches to the start that produced them

Clients that opt in must attach the returned generation to every playback
batch, including keepalives and retries. Each opted-in start issues a fresh
value, even when the capture id stays the same. The current value persists in
the capture manifest so a daemon restart can accept the same client's batches.

On `staleGeneration`, discard the rejected boundaries. If the user explicitly
resumes the capture, build new boundaries from the live playhead and the
generation that start returns. Keep using `lastSeq` for sequence recovery.
Legacy starts keep accepting untagged playback batches and cannot distinguish
a delayed untagged batch from one produced by the current start. Older
daemons omit the generation even when requested.

## Recovering a counter from another browser profile (0.86.10)

If a second capture takes the tap before a batch is admitted, the displaced
session receives the ordinary audio-off response with `staleSeq: false` and
no `lastSeq`. There is no cursor to recover in that case.

The engine retains its accepted sequence across a same-capture start/re-arm.
A profile-local counter alone cannot recover after reinstall, cleared storage,
or a switch to a profile with a lower counter. `lastSeq` lets that client learn
the floor from a stale response. It does not reset the cursor, retired segment
ids or existing files. Gaps in sequence numbers are valid, so clients may
reserve durable blocks and skip unused numbers after worker restarts.

A stale response to a timed-out request does not prove the first request was
unapplied. Recovery must not blindly replay historical segment boundaries;
reconcile at the live playhead, and visibly stop/retry rather than loop forever
if the server is too old or another client keeps winning the sequence race.
