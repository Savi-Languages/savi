# Native playback capture

See [iOS capture](IOS-CAPTURE.md) for the ReplayKit implementation and
physical-device acceptance limits. Simulator transcription alone cannot
establish that another app's audio can be captured on a physical iPhone.

## Android 10 and newer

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

## Acceptance boundaries

- Verify PCM, headers, duration and storage limits first. Exercise the real
  consent dialog, denial, retry, revocation, notification Stop and repeated
  starts in the isolated emulator. The accelerated QA fixture uses ten-second
  parts. Regular builds use ten-minute parts.
- Check the final partial part, background capture, restart, interrupted
  files, account changes and low storage. Preview a saved part in local
  Whisper without uploading recordings or creating learning events.
- Check silent and protected playback separately. Source apps can disallow
  capture. Synthetic audio cannot establish physical source-app compatibility.

The mobile Whisper helper's macOS test package minimum is 13.3, matching its
bundled binary. The desktop app has its own runtime target.

Android source: [playback capture](https://developer.android.com/media/platform/av-capture),
[MediaProjection lifecycle and consent](https://developer.android.com/media/grow/media-projection).
iOS source: [ReplayKit broadcast picker](https://developer.apple.com/documentation/replaykit/rpsystembroadcastpickerview).
