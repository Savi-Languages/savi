# iOS device-audio capture

Implemented on `codex/native-mobile`; physical cross-app acceptance remains open. Do not
count simulator UI, synthetic audio tests, or an unsigned device build as a
verified capture from another app on a physical iPhone.

## Decision and evidence

1. **Current behavior.** Android has consent-based, four-hour capture in ten-minute
   local parts. iOS previously had only audio-file import. The installed Xcode
   26.6 / iPhoneOS 26.5 SDK includes ReplayKit broadcast APIs and does not include
   ScreenCaptureKit. iOS minimum deployment remains 16.4. Latest online Apple
   documentation also describes newer APIs; that does not establish availability
   in this installed SDK or on all supported phones.
2. **Acceptance.** Explicit fresh OS consent; audioApp only; bounded local files;
   review/transcription/save remain separate actions; no automatic network upload;
   own-app playback stops capture; account changes invalidate recording consent;
   stopped and interrupted parts can be reviewed or deleted safely.
3. **Implementation.** A small `SaviCaptureKit` Swift package is shared by the app
   and a ReplayKit broadcast upload extension. The extension links no Whisper or
   Capacitor code. A public `RPSystemBroadcastPickerView` appears in a native
   dialog. Direct ReplayKit avoids a third-party wrapper and preserves the iOS
   16.4 deployment target. Newer ScreenCaptureKit APIs cannot replace this path
   without a verified SDK and OS availability path.
4. **Failure boundaries.** A fresh, one-time, 120-second intent is required even
   when starting from Control Center. The App Group contains only hashed owner
   identity, capture control, local metadata and audio; it has no credentials.
   Per-session and per-part `flock` locks prevent concurrent writers and protect
   active files across processes. Lock inodes are retained. WAV headers are
   checkpointed; interrupted files are repaired under the exclusive file lock.
   A storage failure preserves already completed parts. Source apps and iOS may
   block audio. A four-hour wall-clock and sample cap both apply. A separate
   permit file is removed before control metadata is replaced, so Stop and
   sign-out still revoke recording when a full disk rejects the replacement.
5. **Verification and release.** Storage tests cover consent, account changes,
   crash-style recovery, exact part sample ordering, silence and storage failure.
   Converter tests use real CMSampleBuffers for streaming 48 kHz stereo, 44.1 kHz
   changes and bounded allocation. Native picker/cancellation, extension packaging,
   persisted parts and local transcript preview are verified in Simulator. Remaining
   gates are signing and physical cross-app capture, interruption and lock-screen Stop. Keep the previous verified package
   available until the new installation passes. No HTTP or database changes.

## Signing identities

Normal: `com.savilanguages.mobile` and
`com.savilanguages.mobile.broadcast`, sharing
`group.com.savilanguages.mobile.capture`.

QA: `com.savilanguages.mobile.qa` and
`com.savilanguages.mobile.qa.broadcast`, sharing
`group.com.savilanguages.mobile.qa.capture`.

App and extension must have profiles authorizing their matching App Group. QA and
normal data never share a group. The extension has no keychain-sharing entitlement.
The build script overrides `SAVI_BUNDLE_ID`, allowing the extension to retain its
own bundle identifier. It must not globally override `PRODUCT_BUNDLE_IDENTIFIER`.

No automatic provisioning updates or Apple portal registration are performed by
these build commands. Physical installation remains dependent on the existing
team/profile authorization and registered device coverage.

## Audio and privacy

ReplayKit presents a screen-broadcast permission because its extension supplies
multiple kinds of media. The handler immediately discards `.video` and `.audioMic`.
Only `.audioApp` enters a streaming AVAudioConverter and the 16 kHz mono PCM writer.
Resampler state persists across packets and flushes on format changes and finish.

Before playback or speech, including remote lock-screen play controls, Savi
synchronously invalidates both pending capture consent and the running capture
permit. The handler checks that permit before accepting each audio callback; a
one-second timer also stops sessions that receive no further audio. Starting a
capture pauses Savi's existing player and speech first. This is a conservative
stop behavior, not a claim that iOS provides an Android-style per-UID exclusion.

Local WAV review requests an explicit byte range: Capacitor's iOS media handler
otherwise returns a status-less `URLResponse`, which the review screen correctly
refuses to treat as HTTP success. The range handler returns HTTP 206. The reader
also validates the complete WAV header and declared PCM length before import.

Raw recordings are excluded from device backup. File review copies remain in app
Caches. No video, microphone recording, account credential, network transfer or
learning event is created by the capture extension. Importing or syncing a reviewed
transcript continues through the existing explicit Reading flows.

## Sources and review

- [Apple: broadcast sample handler](https://developer.apple.com/documentation/replaykit/rpbroadcastsamplehandler)
- [Apple: system broadcast picker](https://developer.apple.com/documentation/replaykit/rpsystembroadcastpickerview)
- [Apple: App Groups configuration](https://developer.apple.com/documentation/xcode/configuring-app-groups)
- Installed `ReplayKit.framework/Headers/RPBroadcast.h` and `RPBroadcastExtension.h`;
  `CoreMedia.framework/Headers/CMSampleBuffer.h` in iPhoneOS26.5.sdk.

Best-effort Claude CLI read-only critique was unavailable: timed out after 55
seconds. Local code review and executable tests remain the acceptance basis.
