# Reader/playback PR reconciliation — 2026-10-02

This is fresh branch evidence, not a production release or a claim that the
regular Pixel/desktop installation was replaced. Historical acceptance in
[QA.md](QA.md) remains historical.

## Source and scope

- #61 owns the native build guard and native host. Refreshed against main's
  complete Drive episode identities without dropping account-scoped caching.
- #72 remains based on `codex/native-mobile`. The reconciliation commit
  `a5354b14e` ports the Reader/playback continuation from the older integrated
  branch, without its account-recovery changes or version churn.
- The newer transient native replay fix from `505dfdb1e` is included. Account
  checkpoint authorization is tightened in `8f368846`.
- The runtime source validated here is `730460982`; later documentation-only
  commits do not change the packaged runtime.
- Account-settings/Drive error recovery is a separate main-based change.
  Its redaction must land before the mobile stack is considered releasable.
- #79's vocabulary preparation/backend work is not folded into this branch.
  The integration-only Reading knowledge-authority bridge `ced002765` still
  needs a dedicated reconciliation after its Reading and #79 dependencies.

## Fresh automated checks

- Shared UI: 979 tests, 124 files, passed after the main/#61 merge.
- Mobile TypeScript: 104 tests, 22 files, passed.
- Workspace TypeScript and repository version check passed (0.77.8).
- Android app unit tests: 34 tests passed, including checkpoint owner matching.
- QA web assets, Android debug APK, and app instrumentation APK built.
  Use `:app:assembleDebugAndroidTest`, not the aggregate task: an unrelated
  generated Cordova library test target has duplicate Kotlin dependencies.
- APK SHA-256: `73f640fc3176afce397e0f89ec690a890bd62e64c9e38ef27995bdfb8b5f21cf`.

## Emulator acceptance

The isolated `Savi_Mobile_Small_QA` emulator uses the synthetic
`com.savilanguages.mobile.qa` application only. Its prior QA APK was backed up;
the regular app and personal data were not replaced or cleared.

- Sentence translations default on in Re-listen and Reading. Transcript-wide
  translations can be off while the tapped-word dialog still shows the full
  sentence. An explicit dialog preference off survives reload.
- Shared dictionary Save, Learn, and Mark known actions passed. Mark known
  closes the dialog and updates the token color.
- Native sentence preview stopped at 5.137 seconds, and main Play resumed
  from there instead of zero.
- The native Anki export cache received a nonempty original-audio package;
  Android's chooser activity opened. No external share was submitted.
- Foreground automatic handoff passed from episodes 1 to 2 to 3 while retaining
  the original sleep deadline.
- With the emulator locked, native episode 2 started after 29.7 seconds and
  paused at the real sleep deadline after 34.9 seconds. Explicit system-media
  resume continued from 5,167 ms to 5,211 ms. This is actual elapsed-time
  emulator evidence, not a physical-phone check or a simulated clock.
- The headless-emulator harness now dispatches media commands through Android's
  MediaSession shell interface. Raw key injection while asleep did not deliver
  the resume command; that first attempt was not counted as a pass.
- The Android playback instrumentation run completed with `OK (14 tests)`.
  The external process-restart case is phase-gated. Separate seed and restore
  runs both completed with `OK (1 test)`, with a force-stop between them.
  Checkpoint access to a stored different-account position was denied, and a
  rejected successor left the current episode playable.
- Timing assertions compare adoption against the live engine clock rather than
  a stale MediaSession tick. The sleep test measures from actual audio progress
  and verifies that the real deadline has elapsed before accepting the pause.

## Draft and release gates

- Frozen-WebView encounter and engagement accounting is not repaired by native
  playback adoption. Playback/auto-next can work while those metrics miss time.
  This remains a landing blocker, not a completed feature.
- Automatic sentence-translation provider failure/empty-response recovery still
  needs explicit user-visible retry coverage.
- Physical Pixel acceptance of this exact reconciled head is pending: no USB
  Pixel was available during this run. Do not substitute emulator results.
- Regular desktop installation is not downgraded to this older, subset release
  line; reconcile with the newer installed integration source first.
- The blocked stack stays draft. Human review, fresh dependent-branch
  reconciliation, ASB release-version coordination, and the repository workflow
  are required before release. No merge, migration, or production deployment
  was performed.
