# Native capture implementation plan

Status: Android implementation for 0.67.0; iOS cross-app recording remains open.

Android Settings → Device audio starts an explicit MediaProjection consent flow.
The audio permission enables playback capture; notification permission is optional
and exposes a Stop action in the notification tray. Recording uses only permitted
media/game/unknown-usage playback. Product builds exclude Savi's UID; the isolated
QA build captures only its own original fixture. No microphone or screen-video
source is opened. A visible in-app Stop remains available.

Files are private to an account hash, bounded at ten minutes / 19.2 MB mono 16 kHz
PCM, with both sample and wall-clock limits. Background recording ends on Stop,
projection revocation, account change, task removal or process death. Incomplete
files remain labelled interrupted; silent output is not offered as successful
speech. Review opens the existing local Whisper preview. Saving a book is an
explicit separate action; raw audio is never automatically uploaded. Deleting a
recording also removes its unfinished capture-import draft.

Native acceptance so far: OS consent cancellation, permission denial/retry,
38.176 seconds of audible fixture PCM with exact saved duration, actual eight-
passage English transcript preview, background capture, notification Stop,
silent-source state, account-change isolation and interrupted-file recovery. No real personal recordings
or learning events were created. Physical-device/source-app acceptance is open.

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
