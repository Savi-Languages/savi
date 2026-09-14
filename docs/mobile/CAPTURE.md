# Native capture implementation plan

Status: next parity increment, not implemented in the released native builds.

1. Baseline: desktop captures audio locally; mobile currently imports files and
   runs local Whisper. There is no native system-playback recording service.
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
