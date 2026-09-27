# Re-listen automatic episode handoff — 0.78.3

Source: `2c2292f7c` plus `0cb5da728`, September 27, 2026. Android client
fixes only; no backend/API/schema change, production deployment or merge.

## Reproduced and repaired

- Native successor adoption left the bridge's resume episode identity pointing
  at the predecessor. The new keyed view invalidated the already-playing source.
  Regression failed before the fix and passes without a second native load;
  changing accounts still invalidates the old source.
- A successor prepared after `STATE_ENDED` never triggered native advancement.
  The emulator instrumentation failed on the old service and passes on the fix.
  A late queue cannot override explicit pause or a sentence-preview boundary.
- Releasing the completed decoder erased the sleep deadline. Native transition
  now preserves it and rechecks live play intent, boundary, player identity and
  deadline before advancing. The real elapsed deadline regression failed on the
  old service and passes on the new service.
- The retiring React timer control separately cleared that deadline. Retained
  native audio now carries it into the successor view without extending it;
  cancel and expiry still disarm it. Its regression also failed before the fix.
- A ready retained source now supplies adoption metadata without a seek or
  autoplay call. Preparation retries serialize attempts with 2–30 second backoff,
  cancel on source changes and dispose late/rejected resources.

## Automated and emulator evidence

- 963 shared UI tests and 98 mobile tests pass on the clean committed source.
- Shared/mobile TypeScript checks and global version synchronization pass.
- Android JVM tests and lint pass; normal and isolated QA APK builds pass.
- Android `PlaybackResumptionTest`: 11 tests pass, including native late queue,
  deadline across transition, explicit pause, end-of-file sentence preview,
  resumption and account isolation. The externally orchestrated process/reboot
  scenario remains opt-in; this run is not a reboot test.
- A real QA Re-listen WebView played episode 1 → 2 → 3 in the foreground.
  No synthetic `ended` events were injected. A Maestro immediate accessibility
  assertion and later premature wait failed while native playback continued;
  `check-autonext.mjs` verifies rendered state and actual media-session state.
- Final emulator `emulator-5556` / `Savi_Mobile_Small_QA`: foreground 1 → 2 → 3
  passed, with the original five-minute timer still counting down (3:58), then
  cancelled. Locked/background 1 → 2 at 30.1 seconds and 2 → 3 at 61.4 seconds
  passed using native media-session state. Audio was paused and the temporary
  emulator shut down afterwards. Screenshot: `/tmp/savi-autonext-emulator-5556/foreground.png`.

Native instrumentation runs in `com.savilanguages.mobile.qa`, never the personal
account. `apps/mobile/scripts/check-autonext.mjs DEVICE foreground|locked|locked-sleep` uses
synthetic 30-second recordings. The locked mode detaches from the WebView and
checks Android's media session without waking the screen. Foreground mode also
checks that a five-minute UI timer survives both transitions, then cancels it.

## Build/install boundary

Normal APK SHA256:
`79aaad2478cfcb85c8f84110362c733db6e40ed46c0c915abaf7bf7af6a0a2f8`.
QA APK SHA256:
`e7b291d20a0ac3b90d5e579eb7d1e83445acf88a07d2d045dc96babffab6fc26`.

Pixel 8 `37221FDJH0045P` initially had 0.77.8. Its previous APK was preserved
at `savi-rollout-backups/20260927-autonext-0783/Savi-0.77.8.apk`; application
data is not cleared. The normal 0.78.3 / 78003 APK was installed with `adb install
-r`, and its on-device SHA256 matches the normal artifact above exactly.

## Physical Pixel evidence

- Native suite: the four new regression scenarios passed. The first full run
  passed 10/11 tests; an existing sleep-position-window assertion failed, then
  that entire test passed when rerun separately. This timing flake is retained
  here rather than calling the initial suite fully green.
- Foreground real WebView: episode 1 playing at 18:19:46 UTC, episode 2 at
  18:20:18, episode 3 at 18:20:47. The original timer showed 3:59 remaining and
  was cancelled. Audio was paused. Screenshot:
  `/tmp/savi-autonext-37221FDJH0045P/foreground.png`.
- Locked/background: episode 2 playing after 30.3 seconds, episode 3 after
  61.4 seconds; the WebView debugging connection was closed for this interval.
  The screen remained locked, and native playback was paused after verification.
- QA automation now waits for enabled controls before tapping Play (a faster
  physical phone exposed an early disabled-button tap). A fresh uninterrupted
  run passed; installation and UI test activity must not be interleaved.

- Regular signed-in app smoke after unlocking: library loaded with 18 shows,
  including all 10 Tagusari episodes. The current dock was episode 9 at 0:00,
  different from the earlier pre-install episode-10 checkpoint; no inference is
  made about the cause of that selection change. Brief playback paused at
  2,443 ms and reopening the player showed 2,490 ms, still paused. The test then
  restored the observed starting position (episode 9 at 0:00). Backgrounding and
  reopening retained that paused dock. This is an in-process resume smoke,
  not proof of restoring the earlier episode-10 checkpoint after a process kill.
- Additional locked sleep acceptance at 18:33 UTC: an actual 35-second native
  deadline crossed episode 1 → 2 at 30.1 seconds, then paused episode 2 after
  34.6 seconds measured from screen locking (deadline was set before locking).
  It remained paused; deliberate media-button resume progressed from 3,753 ms
  to 3,950 ms without rewinding. Playback was paused afterwards and the isolated
  QA app stopped. The regular app's native session remained paused at 0:00.
- The initial extra sleep run was invalidated: the test parser included a later
  regular-app paused media session, allowing a premature sleep assertion. The
  parser now isolates the QA session, rejects early expiry, and checks resumed
  position. The corrected full locked-sleep run above passed; a parser isolation
  assertion, script syntax check and diff whitespace check also passed. No
  runtime APK change was needed for this test-harness correction.

## Limits

This remains a one-successor native queue, not a whole-library native playlist.
It requires an available next recording and cannot guarantee unlimited playback
through network loss, force-stop or indefinite WebView suspension. Preparing a
full offline/native playlist is a separate architecture change. No overnight,
iOS-device or extension acceptance is claimed. Desktop/web HTML-audio behavior
is unchanged; the extension version needs reconciliation before a coordinated
release. The unrelated in-progress dictionary refactor was excluded and preserved.
