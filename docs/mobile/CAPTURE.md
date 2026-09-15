# Native capture implementation plan

Status: segmented Android recording for 0.72.0; iOS cross-app recording remains open.

Android Settings → Device audio starts an explicit MediaProjection consent flow.
The audio permission enables playback capture; notification permission is optional
and exposes a Stop action in the notification tray. Recording uses only permitted
media/game/unknown-usage playback. Product builds exclude Savi's UID; the isolated
QA build captures only its own original fixture. No microphone or screen-video
source is opened. A visible in-app Stop remains available.

Files are private to an account hash. One consent session records continuously
for up to four hours, bounded by both sample and wall-clock limits. It rotates
through numbered ten-minute / 19.2 MB mono 16 kHz PCM parts without restarting
AudioRecord or losing the remainder of a buffer at a file boundary. Each part
has a session UUID and number; older single-file recordings remain readable.
Completed parts are finalized independently, and opening another part checks
free storage. Stop finalizes the current partial part without creating an empty
trailing file. Each part can be reviewed separately through the existing bounded
local Whisper flow. Background recording ends on Stop,
projection revocation, account change, task removal or process death. Incomplete
files remain labelled interrupted; silent output is not offered as successful
speech. Review opens the existing local Whisper preview. Saving a book is an
explicit separate action; raw audio is never automatically uploaded. Deleting a
recording also removes its unfinished capture-import draft.

Native acceptance so far: OS consent cancellation, permission denial/retry,
38.176 seconds of audible fixture PCM with exact saved duration, actual eight-
passage English transcript preview, background capture, notification Stop,
silent-source state, account-change isolation and interrupted-file recovery. No real personal recordings
or learning events were created. Physical-device/source-app acceptance is open. The 0.72 accelerated fixture
uses ten-second parts only in the isolated QA bundle; normal builds always use
ten-minute parts. Seven segmentation tests cover exact PCM across boundaries,
whole-session bounds, file-open failure, interruption, legacy metadata and active
file/account guards. Native acceptance produced five parts totaling 40.8 seconds,
continued in the background, retained identical durations after process restart,
and opened Part 2 in local Whisper as a two-passage transcript preview. The
transcript was not saved to a personal account. A first Maestro playback attempt
did not start its fixture; actual audible acceptance used the rendered QA button
and native system consent, with subsequent restart/transcript Maestro checks.

The mobile Whisper helper's macOS test package minimum is 13.3, matching its
bundled official binary; this does not change desktop Savi's own runtime target.

## Implementation plan and remaining platform work

1. Baseline: desktop captures audio locally; mobile imports files and runs local
   Whisper. Android now has a native playback recording service; iOS does not.
2. Acceptance: explicit user start/OS consent, visible recording state and Stop,
   owner-scoped local audio, stop on permission revocation, and review before any
   Reading save. Capturing must not upload raw audio or invent learning events.
3. Android path: Android 10+ AudioPlaybackCapture plus MediaProjection and a
   foreground service. Capture permitted media/game audio, exclude Savi's own UID
   in ordinary builds, and write bounded mono 16 kHz WAV off the main thread.
   The QA bundle may capture only its original synthetic playback for acceptance.
4. Failure handling: denied/revoked permissions, silent/protected sources, full
   storage, app/process interruption, account change, repeated start/stop, and
   incomplete recordings. Unavailable sources must be labelled, never reported as
   successfully captured. Source apps can disallow playback capture.
5. Validation: first test PCM/header/duration/storage boundaries, then real OS
   consent and fixture capture on the dedicated Android emulator, then local
   transcription/preview. iOS cross-app capture requires a ReplayKit broadcast
   extension and shared-container/signing work; simulator file transcription is
   not evidence of iOS cross-app capture or physical-device readiness.

Android source: [playback capture](https://developer.android.com/media/platform/av-capture),
[MediaProjection lifecycle and consent](https://developer.android.com/media/grow/media-projection).
iOS source: [ReplayKit broadcast picker](https://developer.apple.com/documentation/replaykit/rpsystembroadcastpickerview).

This plan changes no cloud endpoint or database. Existing Reading and event
contracts remain unchanged. No production recording is used for synthetic QA.
