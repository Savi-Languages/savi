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

## Draft and release gates (at the 0.77.8 run)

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

## 2026-10-03 follow-up: 0.77.9

The follow-up adds shared word-dialog translation loading/error/Retry and an
Android-only native listening-time journal. See
[the accounting contract and remaining limits](LISTENING-ACCOUNTING.md).
The old APK hash and runtime checks above do not apply to this follow-up.

Design review compared recovering time from resume-position deltas with native
sampling. Position deltas alone were rejected because seeks, pauses and speed
changes cannot be distinguished after the fact. A read-only Claude CLI critique
also highlighted immutable IDs, crash recovery, account ownership, storage
retention and platform parity. The implementation exposes only sealed sessions;
open checkpoints never enter the sync queue. Backup is disabled in the manifest.

Regular installed Pixel and Mac apps were both verified as **0.79.0** and left
untouched. This branch is an older subset, so regular-app delivery requires
reconciliation with that integration source before replacement. Pixel was
connected but locked when physical acceptance was requested.

Background word encounters remain blocked on separately approved endpoint
idempotency work. Native WPM fields and iOS background accounting are not
implemented here. No backend endpoint/schema change, production write, merge or
deployment is included. ASB release-version coordination remains a landing gate.

### Follow-up verification and unresolved device failure

- Shared focused checks: 22 passed (13 word-dialog, 5 reading-cache, 4 playback
  adapter). Mobile full suite passed 109 tests before the final account-gate
  changes; the final sync/lifecycle files passed 9 tests afterward.
- Android JVM tests: 40 passed. Final mobile TypeScript, QA asset sync, Android
  debug build, version consistency (0.77.9), and `git diff --check` passed.
- A broad shared-UI run was stopped under severe host pressure, not counted as
  green. An isolated seven-file rerun passed 27/28; the remaining fixture's
  one-second startup deadline was updated with the existing #81 test-only
  change. That file then passed all 4 tests separately. This is not a fresh
  complete shared-UI suite pass.
- Final QA APK SHA-256:
  `fbf1ba6ba7f204c0ce5631260c3f17365649025c436df47de68b47eb2c6e50bf`.
  Both QA and instrumentation APKs installed successfully on emulator-5556.
- **New native device tests: 1 passed, 1 failed.** Crash-checkpoint recovery
  produced a stable, owner-isolated session. The eight-second background sleep
  test paused but found zero sealed records instead of one. This is unresolved
  and remains a release blocker; do not describe native accounting as verified.
- The separate cold-process script could not obtain a usable QA WebView within
  its deadline. Translation UI automation timed out navigating the local page;
  a second attempt was stopped when the emulator became unresponsive. A native
  screenshot did confirm the QA shell rendered, but this does not verify retry.
- Host diagnostics showed about 24 GB swap in use and Android main-thread
  stalls including 824 skipped frames. Because the clock deliberately rejects
  sample gaps over five seconds, starvation is a plausible cause of the empty
  record, **not a proven root cause**. Reproduce on a responsive emulator and
  physical Pixel, and fix any remaining native defect before acceptance. No
  timing/accounting assertion was weakened to claim a pass.
- Pixel disconnected before physical acceptance. Normal Pixel/Mac apps were
  not replaced. Only this run's temporary emulator/build processes were stopped;
  user-owned Aside jobs and regular applications were left running.

Next acceptance work: rerun the two new device cases, full native regression
suite, installed translation failure/Retry and cached reload, and locked
auto-next/sleep behavior on a responsive emulator before physical Pixel QA.

### Physical Pixel follow-up (2026-10-03)

Pixel 8 reconnected and was verified unlocked. Installed the same SHA-256
`fbf1ba6ba7f204c0ce5631260c3f17365649025c436df47de68b47eb2c6e50bf`
QA APK (runtime source `07b7a3529`). Only `com.savilanguages.mobile.qa` was
replaced, with data preserved. Its prior 0.79.0 APK is recoverable at
`/tmp/savi-pixel-qa-backup.dvGSWP/Savi-QA-0.79.0.apk`. The regular app remains
0.79.0 and was not replaced or cleared.

- Both new native listening tests passed separately (`OK (2 tests)`), including
  the background/sleep case that failed on the loaded emulator.
- Full native playback instrumentation returned `OK (16 tests)`. The external
  process-restart test is still assumption-gated in that command; this result
  is not a claim that its separate seed/restore phases ran on the Pixel.
- Installed translation failure/Retry passed: failure remained visible alongside
  dictionary actions; Retry restored the full sentence. A subsequent preference
  check passed in both Reading and Re-listen, including off persistence through
  reload and independence from transcript-wide translations. Native screenshots
  were inspected at `/tmp/savi-pixel-translation-error.png` and
  `/tmp/savi-pixel-translation-recovered.png`.
- The translation harness initially used the visual label instead of the
  accessibility name for Mark known; corrected to `Already know this word`.
  CDP screenshot capture then timed out, so native ADB screenshots were used.
  `--no-screenshot` skips only that capture, not any UI assertion.
- **Cold-process journal recovery remains inconsistent.** The initial locked
  run recovered no fixture records. A repeat with pre-termination diagnostics
  saw an open 8,691 ms checkpoint and a playing native MediaSession; after
  force-stop/reopen it recovered one 13,279 ms record with an immutable UUID,
  denied another account, and acknowledged only the fixture. The diagnostics
  add elapsed time before termination, so this pass does not resolve the first
  failure or establish host load as its cause. The harness now retains these
  diagnostics for the next reproduction. No runtime fix was applied this turn.
- Locked auto-next/sleep passed with actual elapsed time: episode 2 started
  after 29.9 s, paused after 35.4 s, stayed paused, then deliberate MediaSession
  resume advanced from 4,389 ms to 5,781 ms rather than restarting.

The physical checks above are fresh evidence, not a substitute for the failed
emulator result. Keep the PR draft: resolve the intermittent cold journal case,
rerun responsive-emulator acceptance, and complete the remaining accounting and
integration gates. No merge or production deployment occurred.

### Cold-restart failure resolved: QA readiness race (2026-10-03)

The inconsistent cold-journal result above was a **test harness defect**, not
evidence that the native journal discarded a saved record. No production
playback/storage code was changed for this correction.

Evidence and causal chain:

1. Moving all diagnostics after force-stop reproduced the empty journal on the
   Pixel without extending the listening window. The file already had no open
   fixture checkpoint before app restart, ruling out restart deserialization as
   the point of loss in that run.
2. Android audio history showed a decoder/AudioTrack created but no audio-start
   or audio-focus request in failed cold runs. Successful runs had both.
3. Both test readiness gates used `page.waitForFunction(async () => ...)`.
   Installed Playwright 1.63.0 checks the returned Promise for truthiness before
   its resolved boolean. A QA-WebView probe with a predicate that becomes true
   only on its third call returned `{resolved:false,polls:1}`. Thus the test
   sometimes sent Play before `ready`, when the native service correctly ignores
   that premature command, then incorrectly proceeded as though audio advanced.
4. Replaced those gates with polling of the **resolved** native status using
   [`expect.poll`](https://playwright.dev/docs/test-assertions#expectpoll): require
   `ready === true` before Play and `playing === true && position > 0` afterward.
   Diagnostics now run only after process termination. The actual app's
   `NativeAudio.playNative` already awaits its native readiness promise; it does
   not use the defective test path.

Verification, with the unchanged 0.77.9 QA APK and no extra pre-kill delay:

- Three consecutive physical Pixel locked/force-stop/reopen runs passed. Each
  waited 12 real seconds after confirmed progress and recovered exactly the
  persisted fixture checkpoint: 8,873 ms, 8,851 ms, and 8,827 ms respectively.
  These are checkpointed credits, not a claim of exact 12-second accounting;
  the existing periodic checkpoint still has an unsaved tail.
- Every run verified immutable repeat reads, rejection of another account,
  and fixture-only acknowledgement. No synthetic data was uploaded.
- Three new harness regression tests passed: delayed readiness, never-ready
  timeout, and Play resolving without media progress. They run through
  `pnpm --filter @savi/web test` and the existing recursive `test:ts` command.
- All 18 native-audio adapter tests passed, including the existing regression
  that an early user Play waits for native decoding.

This closes the specific cold-journal inconsistency reported above. It does not
retroactively turn the separate overloaded-emulator instrumentation failure into
a pass, or satisfy the remaining background-word/WPM/iOS/integration gates.
Regular 0.79.0 apps remain untouched; the PR stays draft. The QA app was stopped
after testing. No new APK, merge, or production deployment was needed.
