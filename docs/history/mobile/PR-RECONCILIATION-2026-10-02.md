> **Historical evidence.** These results apply to the revision and environment tested.

# Reader/playback PR reconciliation — 2026-10-02

This is fresh branch evidence, not a production release or a claim that the
regular Pixel/desktop installation was replaced. Historical acceptance in
[QA.md](../../mobile/QA.md) remains historical.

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
[the accounting contract and remaining limits](../../mobile/LISTENING-ACCOUNTING.md).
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

### Broader regression and physical position recovery (2026-10-03)

These checks used runtime source `07b7a3529`, the same 0.77.9 QA APK/hash above,
and harness source `3456a3746` plus the focus-assertion correction below.

- Pixel `externalProcessRestart` ran its **separate seed and restore phases**,
  with an explicit QA-package force-stop between them. Both returned
  `OK (1 test)` (2.719 s and 2.473 s). This closes the dedicated playback-position
  recovery gate that the ordinary instrumentation suite assumption-skips; it
  is distinct from the listening-journal checkpoint test.
- The full mobile suite passed **113 tests / 24 files**, run with one worker
  and no file parallelism. An earlier command accidentally forwarded worker
  flags after `--`, leaving concurrency enabled; it had three timeout failures.
  The corrected command passed without changing tests or their time limits.
- The full shared UI suite passed **984 tests / 124 files** in 44.14 s, also
  serial. Its first run had 981 passes, two 5-second timeouts and a focus
  assertion race. The affected 43 tests first passed unchanged in isolation.
  The focus assertion now waits for React's passive focus effect instead of
  assuming that finding the new heading also means focus has moved. The same
  correction already exists in integrated-source commit `6b54806a2`. No product
  behavior or timeout was changed.
- The isolated `Savi_Mobile_Small_QA` emulator booted, and its installed APK's
  SHA-256 exactly matched the tested Pixel APK. The two-case native accounting
  invocation then stalled during test startup. After several minutes, only
  partial instrumentation progress was available. QA was force-stopped and
  this task's emulator shut down; the resulting process-crashed result is from
  that termination, **not a passing run or a diagnosed app crash**. Responsive
  emulator acceptance remains open. User-owned processes were not stopped.
- The Pixel disconnected before final cleanup could be reissued. The completed
  external-restart test pauses playback and cleans up its synthetic session;
  no regular app was replaced or cleared.

The live human review still requests changes. Its original base/version issues
have changed since that review: the current base is `codex/native-mobile`, its
cached head `abcfa3ba8` is an ancestor, and this branch has a version/changelog.
The retained-source adoption guard is tested in `playbackElement.test.tsx`.
These facts do not dismiss the human review. Background word encounters are
still view-owned; native Android time and auto-next do not complete that part
of the review. Native WPM, iOS accounting, newer installed-source reconciliation,
and ASB version coordination also remain separate gates.

Draft native CI jobs intentionally skip drafts. Do not work around that policy
with manual dispatch or mark the PR ready while the functional blocker remains.
No merge, migration, production deployment, or traffic change occurred.

### Approved heard-event API work: receipt decision pending

The user approved an optional stable `eventId` on `/v2/events/heard`. A new
local HTTP regression was run against the current handler with an in-memory
store: post Spanish `gato gato`, recreate the router over the same store, then
retry the identical event ID. The second call left **4** encounters where **2**
were expected. This is direct reproduction of retry double-counting, not a
production-data experiment. The new regression remains uncommitted WIP until
the implementation can make it pass; it is not part of a green PR claim.

The obvious schema-free UUIDv5-per-user/event/token-index approach has a
limitation: tokenization changes can produce additional indices on a later
retry. A durable per-account receipt, committed atomically with the encounters,
would preserve the original result across analyzer upgrades, concurrent calls,
lost replies and empty-token results. An in-memory dedupe map or a read-before-
write check alone cannot provide that guarantee.

Explicit approval was requested for the additional receipt table. Until that
decision, no API implementation or database migration is applied. Proposed
acceptance includes same-ID retries, distinct listens, repeated words within
one line, cross-account IDs, concurrent writes, conflicting payload reuse,
legacy no-ID clients, zero-token results, and transaction rollback. Queue IDs
must also support existing non-UUID `q-...` fallback IDs; forcing UUID parsing
would break queued LAN-development events. Native background word production
must remain disabled until the server contract is actually deployed through
the approved merge workflow, not merely present in this branch.

A read-only Claude critique was attempted but did not return within seven
minutes; it was stopped and is not counted as completed review.

### Approved heard-event receipts implemented locally (0.77.10, 2026-10-03)

The user subsequently approved the receipt-table recommendation. This milestone
implements optional stable `eventId` values on `/v2/events/heard`, plus additive
migration `0032_heard_event_receipts.sql`. Slots 0027–0031 belong to newer
integration work; this independent migration does not reuse them. No shared
database or production environment was used.

- Receipts are account-scoped and committed in the same transaction as all
  token encounters. Concurrent retries return the original count, including
  zero, without re-inserting tokens. Changed content with the same ID returns
  409; distinct genuine listens retain distinct IDs. Legacy no-ID requests keep
  their existing behavior. Canonical fingerprints include account and normalized
  defaults, not analyzer output, so later tokenization changes cannot add words
  to an already accepted request.
- The shared offline queue reuses its persisted ID after restart or a lost
  response, preserving a supplied producer ID when present. A conflicting
  heard event stays saved under its original ID, while unrelated queued events
  can proceed. Settings' manual sync result reports that repair is needed.
- New tests first reproduced double-counting, absent stable queue IDs, and a
  conflict blocking later queue entries. All now pass. Two completed read-only
  Claude critiques informed the conflict handling, account-scoped fingerprint,
  pooler-compatible statements, and isolated cleanup coverage. Receipt expiry
  was deliberately rejected: without a bounded offline retry window it could
  allow an old event to count again.
- Final cloud library suite: **179 passed**; API: **86 passed**. Shared UI:
  **988 passed / 124 files**. Mobile
  adapters: **113 passed / 24 files**. UI typecheck and repository version check
  passed. The version is synchronized within this repository at **0.77.10**.
- Real Postgres acceptance: **1 passed**, exercising eight simultaneous HTTP
  retries, reconnect/replay, accounts, distinct listens, competing conflicting
  requests, changed/empty analysis, deliberate insert failure and full rollback,
  RLS denial for a non-owner role, and account-scoped receipt cleanup. Migration
  rerun was also exercised. The existing normal multi-stream Postgres ingest
  regression separately passed **1 test** after extraction of its shared insert
  helper. These used disposable loopback database `savi_heard_qa` on port 55482;
  the new test refuses a non-loopback or differently named database.

This fixes retry duplication only when the receipt-aware backend is deployed.
Older servers ignore `eventId`; the new response echo documents how consumers
can identify receipt support. Native background word production remains a
separate blocker and is not enabled by this change. Previously duplicated
production records are not modified. The table has no TTL and stores no raw
sentence/audio; its private fingerprint is not a claim of anonymization.

No current Pixel was connected, and no new emulator/device or desktop acceptance
run is claimed for this milestone. Regular 0.79.0 apps were not downgraded or
replaced by this older subset branch. Installed-source reconciliation, native
background word/WPM work, iOS accounting, responsive emulator acceptance, human
review and ASB version coordination remain release gates. The unrelated ASB
integration checkout was left unchanged. PR #72 remains draft without a backend
preview label: no merge, production migration, deployment or traffic change.

### Native background words staged and emulator-tested (0.77.11, 2026-10-04)

This milestone implements the next approved step in the same reader/playback
worktree: Android-native cue accounting and a durable heard-event handoff. It
does **not** enable the feature in the regular app or deploy the receipt backend.

Decision / risk passes:

1. Existing evidence: word encounters were emitted by `PlayerView`'s JavaScript
   tracker; native `ListeningJournal` covered time only. A frozen WebView could
   therefore lose words while the native player kept speaking.
2. Target: count actual subtitle overlap in foreground/background; exclude seek
   jumps, pauses and missing-sample gaps; preserve genuine repeat listens and
   immutable IDs through restart, offline storage and retry.
3. Chosen implementation: pure `HeardClock`, SQLite `HeardJournal`, current and
   successor cue preloading, account-scoped bridge read/ack, and durable queue
   copy before native acknowledgement. SQLite avoids rewriting an entire JSON
   backlog for every subtitle. Reconstructing encounters from a final position
   was rejected because it cannot distinguish seeks from listening.
4. Safeguards: native ownership is confirmed per player **and episode** before
   JS suppresses its own events; missing/rejected cues keep foreground fallback.
   Explicit ends exclude subtitle gaps. Overlap clips the credit window without
   lowering the original half-cue threshold. Late successor-sidecar results are
   cancelled, and sidecar failure does not prevent ready successor audio.
   Source replacement flushes under the old identity. Storage failure suspends
   native tracking without stopping audio. No transcript enters analytics.
5. Rollout: Android QA package only. Normal-package enablement needs deployed
   receipts, installed-source reconciliation, physical testing and a reviewed
   gate change. Partial cue coverage can be lost on process death; only sealed
   encounters are durable. No WPM or iOS native accounting is claimed.

Verification:

- `heardSync` tests were introduced before implementation and failed on the
  absent handoff module. The native-clock test attempt initially hit a missing
  `ANDROID_HOME`, not a product regression; it is not claimed as a red test.
  A later overlap-threshold regression failed before the threshold fix and
  passed afterwards.
- Final shared UI: **991 tests / 125 files passed**. Mobile: **119 tests / 26
  files passed**. Android JVM: **46 tests passed**, including six cue-clock
  cases. Mobile bundled build/typecheck, shared UI typecheck and repository
  version check passed. ASB version coordination remains pending.
- A completed read-only Claude design critique prompted per-episode ownership
  checks and confirmed the seek/identity/durability risks. The follow-up CLI
  critique did not return after eight minutes and was stopped; it is not
  counted as completed review.
- The normal QA AVD had been moved to an ExFAT external disk. A sampled emulator
  stack was stuck in `filelock_create_timeout`, before opening its ADB ports.
  This task stopped only its own stalled emulator and copied that isolated QA
  AVD into `/tmp/savi-heard-avd.nCKvI7/Heard_QA.avd` on the internal disk. The
  temporary copy booted immediately as `emulator-5556`; original AVD data was
  not removed or reset. User-owned apps/processes were not stopped.
- Real Media3 fixture playback: **3 focused instrumentation tests passed**
  (17.262 s), covering a real elapsed 7.5-second locked sleep deadline, exact
  cue counts, background auto-next with correct episode attribution, durable
  journal reopen, account isolation and owner-scoped acknowledgement.
  The first run failed two assertions because the harness mistook transient
  seek/next buffering for the final sleep pause. Waiting for both the actual
  deadline and paused state corrected the test; no product timeout was changed.
- `externalHeardRestart` ran in separate seed and restore invocations with an
  explicit QA-package force-stop between them: **1 passed** in 3.529 s, then
  **1 passed** in 3.338 s. The cold process read byte-identical prior events,
  resumed from disk-cached cues without metadata resubmission, and added fresh
  encounters. A journal reopen alone was not used as proof of process recovery.
- The full native suite then reported `OK (20 tests)` in 51.306 s: **18 executed
  scenarios passed; two external-restart methods were assumption-skipped**.
  The new heard-restart method was separately exercised above; the older
  position-restart method was not separately rerun in this milestone.
- Installed emulator QA identity: `com.savilanguages.mobile.qa`, **0.77.11 /
  77011**. Final APK SHA-256:
  `80b7dee29731b09d3f511095e757b707b988124a5c5e767519c78c169a3ace15`.
- Manual bundled-UI smoke check opened the player and started real native
  playback: the UI showed 0:11 / 0:30 with Pause, and Android's media session
  independently reported PLAYING at 10,993 ms. Screenshot:
  `/tmp/savi-heard-player-playing.png`. Controls and subtitle layout rendered;
  this synthetic UI check is not a claim of production receipt ingestion.

No physical Pixel was visible on ADB during these checks. The regular Mac app
was freshly confirmed at 0.79.0 and was not downgraded; no regular phone app
was installed or cleared. Native producer behavior remains gated off outside
QA, and QA uses synthetic/local API fixtures, not production writes. PR #72
was verified still draft without a backend-preview label. No merge, shared
database migration, deployment, or traffic change occurred. Physical acceptance,
normal-source reconciliation, receipt deployment, iOS/WPM and human review
remain unfinished release work.

### Physical Pixel acceptance (0.77.11, 2026-10-09)

Tested the staged native background-word feature on the user's connected,
unlocked Pixel 8, Android 17 / API 37, build `CP3A.260905.009`. Installed only
`com.savilanguages.mobile.qa` and its instrumentation package. The regular
`com.savilanguages.mobile` app remained **0.79.0 / 79000**, with its data intact.
The QA app was updated from 0.77.9 to **0.77.11 / 77011**, using the exact
previously emulator-tested APK from source commit
`f009178a231d7f12473982fe1dca317310cd6907`:

- App SHA-256: `80b7dee29731b09d3f511095e757b707b988124a5c5e767519c78c169a3ace15`.
- Instrumentation SHA-256: `86d07275ee92de5fa9ec8c4dfda4bf58ef353af55c760b3fa0ec2cecba3caa3d`.

Fresh device results (real native Media3 playback, synthetic/local fixtures):

- **17 unlocked native scenarios passed** in 52.463 s, with no skipped tests.
  Coverage includes background auto-next and correct episode attribution,
  listening-time persistence, sleep across an episode transition, journal
  reopen and account isolation, silent restoration, subtitle pause/resume
  without rewinding, and definition-preview completion without auto-next.
- **Heard-event process restart passed** in separate seed (4.671 s) and
  restore (4.409 s) invocations, with an explicit QA-package force-stop between
  them. Previously sealed events remained byte-identical, and resumed native
  playback generated new events using disk-cached cues without resending them.
- **Playback-position process restart passed** in separate seed (2.587 s)
  and restore (2.533 s) invocations, again force-stopping only QA between them.
  The restored paused media session matched the durable checkpoint and resumed.
- **Locked-screen sleep/word accounting passed** in 9.453 s, with a real
  7.5-second deadline. Independent Android state captured during playback
  showed `mWakefulness=Dozing`, keyguard `showing=true`, `inputRestricted=true`,
  and the QA media session PLAYING at 2,837 ms. The deadline paused playback;
  exactly three expected cue events survived disk reopen, and wrong-account
  access/acknowledgement could not consume them.
- Manual bundled-player smoke check showed the rendered shared player,
  unobstructed bottom playback controls above the gesture bar, 0:06 / 0:30,
  and Pause. Android independently reported QA PLAYING at 6,271 ms. A Telegram
  bubble overlaid the left subtitle area; it was left alone. Screenshot and
  raw test logs are local evidence under
  `/tmp/savi-pixel-heard-20261009.PwZCFV/` (`player.png`, `native-unlocked.log`,
  `heard-{seed,restore}.log`, `position-{seed,restore}.log`, `locked-sleep.log`,
  `locked-state.log`, `final-state.log`).

In total, **18 native scenarios plus both two-phase process-restart checks
passed** (22 successful test executions; zero failures or assumption skips).
No new product fix was needed. The QA app was stopped after testing; regular
Savi remained paused and was neither replaced nor cleared. The lock-screen
test leaves the phone locked. These short fixture tests do not establish
overnight/Doze endurance or production receipt ingestion.

This closes physical acceptance for the staged QA producer, not regular-app
delivery. PR #72 was freshly verified open/draft at the tested source revision,
with no backend-preview label. The QA-only gate remains unchanged. Regular
source reconciliation, reviewed normal-package enablement, receipt deployment
through a user-merged PR and the repository workflow, iOS/WPM, and human review
remain separate release work. No production writes, migration, merge,
deployment, or traffic change was performed.
