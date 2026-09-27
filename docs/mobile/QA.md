# Native mobile acceptance

## Android media resumption — 0.78.0 (September 27)

Implemented on `codex/reader-playback-polish-077-integrated`. Production is not
deployed and the physical Pixel was absent from `adb devices` throughout this
verification. The normal and separate QA APKs both build successfully.

On Android 16 `Savi_Mobile_Small_QA` (`emulator-5556`), six instrumentation
scenarios pass: silent recent-media browsing, checkpoint playback/pause,
WebView adoption without rewind, an actual one-second sleep deadline while
backgrounded followed by deliberate resume, missing-file suppression, and
normal-load/preview isolation plus explicit dismissal/account change. The
runner also discovers a seventh two-phase test, skipped in the ordinary suite.
That test was run separately in seed and restore phases with an actual emulator
reboot between them: both phases passed, and the restored descriptor/position
matched without an in-memory player.

Android SystemUI independently discovered the browser service after reboot,
retained a `resumption=true` entry, and displayed the paused recent-episode card
in expanded Quick Settings. A real tap on its Play button (without opening Savi)
created a foreground service and a native PLAYING session at 1.25x. Screenshots
captured the resumable and playing cards. The small-screen emulator's existing
720x1280/360dpi overrides were temporarily changed to 1080x2400/420dpi to inspect
the entire expanded Quick Settings card, then restored. Synthetic audio was
paused afterward; personal app data was not touched.

All 98 mobile JavaScript tests, nine shared playback/preview/boundary regression
tests, mobile TypeScript checks, Android JVM tests, and version consistency
checks pass. The emulator adoption test initially exposed a 8–94ms difference
between the immediate pause clock and ExoPlayer's settled clock; a guarded
follow-up native checkpoint now captures the settled pause position.

Not verified: the physical Pixel, an overnight/low-battery retention period,
the actual ten-minute idle timeout, Bluetooth cold-start media buttons, or
locked-phone sleep-timer expiry. Android controls card visibility; force-stop,
explicit system dismissal, disabled media resumption, and evicted audio are not
promised to retain a working card. Claude CLI critique was attempted but timed
out without findings; direct source review and runtime checks were used instead.

No server changes, database writes, production deployment, or PR merge were
performed for this Android feature. Earlier uncommitted shared dictionary work
was preserved separately and is not part of this feature's verification claim.

## Reader layout and knowledge cues — 0.77.8

The normal 0.77.8 APK was installed in place on a physical Pixel 8, preserving
the authenticated library and account-scoped Reading state. The full-screen
player and bottom navigation stay above Android's gesture area. Reading no
longer overlaps the retained episode mini-player, uses compact passage play
controls with full touch targets, and leaves visible backdrop around the word
dialog for tap-to-dismiss. Furigana, passage translations and the word-color key
remain visible at their enabled settings.

The real Tagusari Bros. S01E02 reading now renders `来ました` entirely neutral:
the analyzer reports `来る` as known while the grammar-only `ました` compound
remains unassessed instead of being colored as a new word. Marking a highlighted
word known returns every matching occurrence to neutral white immediately. The
color key and token labels also expose learning state without relying on color
alone. The isolated Android QA app independently verified a learning word moving
from blue to white while known and grammar-only tokens remained white.

Validation passes 927 shared UI tests, 93 mobile tests, 12 targeted cloud tests
and four Android/desktop Reader viewport checks. The Pixel AnkiDroid refresh
updated the account's compact evidence snapshot from 2,227 to 2,401 entries
without changing Anki cards, schedules or ratings. The shared Anki + Savi cloud
classifier is tested but is **not production-live** until this branch is merged
and deployed through the repository workflow; the client-side grammar and
unassessed-token fixes are already present in the installed 0.77.8 app.

## Playback and Reader recovery — 0.77.1

The Android QA build passed the complete Reader flow, sentence-boundary flow
and background-boundary flow on `Savi_Mobile_Small_QA`. A 384,044-byte Reader
WAV retained SHA-256
`19867511108618fccbf27a85d1a6f2b905aec34f7e8c9f5a440b37fb5f49b379`
before and after an in-place APK update. The updated app reopened that same
private Data file and played it; the QA launch no longer reseeds the fixture and
therefore cannot hide a persistence failure.

The normal 0.77.1 APK was installed in place on a physical Pixel 8 over 0.77.0.
The authenticated library remained available. After a forced cold start,
Antihero S01E04 restored paused at 34.381 seconds. Playing Tagusari Bros. S01E02
inside Reading temporarily acquired the native player; leaving Reading restored
Antihero, still paused at exactly 34.381 seconds. This acceptance advanced the
personal Tagusari S01E02 reading progress from 0% to 1%. No transcript upload,
release, merge or production deployment was performed.

Regression coverage includes native-file publication/migration failure,
transient playback ownership and queue preservation, stale native checkpoint
ordering, asynchronous Reader source listener lifetime, local-only transcript
evidence fallback and truthful target-subtitle failures. All 920 shared UI tests,
90 mobile tests, affected typechecks, Android normal/QA builds and version
consistency checks pass. Evidence is under
`.test-runtime/mobile-parity-evidence/0771-playback/`.

## iOS device-audio implementation — 0.73.0

Implemented a ReplayKit broadcast extension and shared local storage. Seventeen
Swift tests pass, including one-time consent, sample-exact part boundaries,
account isolation, active-file locking in a separate process, kill recovery,
silence, full-disk revocation and streaming audio conversion. All 74 mobile tests
and all host typechecks pass. The complete shared UI suite, including the
hiragana display regression, passes all 824 tests with two workers.

Both 0.73.0 QA native builds pass. The final iOS QA build also passes the complete
native consent cancellation/retry flow. Normal installed apps and the signed
development IPA remain at the previously verified 0.72.1; normal 0.73.0 packaging
and physical-device signing are pending.

On iPhone 17e / iOS 26.5 Simulator, the original 30.261-second QA recording was
converted into four accelerated ten-second parts. Every part's PCM length and
numbering were verified, then verified again after process restart. Part 3 opened
in Reading and produced a two-passage Tiny-model transcript preview. The Save
reviewed transcript button was left untouched. Native broadcast-picker
presentation, cancellation of its pending intent, and retry also passed.

The native test found a real iOS read bug: Capacitor's local media response lacks
an HTTP status unless Range is requested. The review reader now requests an
explicit range on iOS and validates the complete WAV header and byte count.
Previously failing regressions cover status-less media, truncated files and
cancellation, while preserving the Android read path.

Evidence is under `.test-runtime/mobile-parity-evidence/073-ios-capture/`, including
`logs/`, `fixture-files.json` and `screenshots/native-ios-capture-*.png`. The initial
Maestro run used stale tap positions after layout changes; state-sensitive taps
now retry only when nothing changes. Its restart connection was lost once while
the app remained running, so storage and post-restart review use separate driver
sessions. Consent text was split into separate accessibility nodes; the test
asserts the actual Cancel recording request control. None of these runner failures
is counted as a passing run.

This is **not** physical cross-app capture acceptance. The simulator's broadcast
button does not establish that OS recording session. Normal simulator builds show
an explicit physical-device requirement; QA-only fixture code is compiled out of
normal builds. The signed device build failed because the existing team profiles
lack App Groups. No provisioning changes, raw-audio uploads, learning-history
writes, database migrations or endpoint changes were performed. See
[the implementation and signing requirements](IOS-CAPTURE.md).


## Stats source names — 0.72.1

Both native Maestro flows show names from a simulated Drive library with the
desktop daemon disabled, update show/episode labels after a rename, and remove
stale names when the fixture library disappears. Three new regression tests
bring shared UI coverage to 823 passing tests. All host typechecks and 70 mobile
tests pass. Signed-in Android word browsing and an unmatched search also passed
without learning-history writes. Japanese frequency bands correctly remain
unavailable on the shared backend; the old Spanish-only explanation was fixed.

Normal/QA builds and the strict-signature-verified development IPA use source
`e73d1751`. Both normal 0.72.1 apps are installed with their signed-in 15-show
libraries preserved; normal packages exclude QA fixtures. Native evidence is in
`.test-runtime/mobile-parity-evidence/0721-stats-{android,ios}` and `0721-normal`.
Android text assertions account for WebView combining each source row into one
accessibility node. Initial navigation and exact-span selectors failed before
being corrected; the final full flows passed on both platforms.

## Continuous Android capture — 0.72.0

Seven new segmentation regressions bring native JVM coverage to 20 passing tests;
Android lint, 70 mobile tests and mobile type checking pass. Tests cover exact PCM
order, no empty trailing file, whole-session bounds, a failed later file open,
interruption, legacy metadata and active-file/account guards.

Actual Android fixture capture produced five numbered ten-second parts totaling
40.8 seconds, four audible, including 24 seconds with Savi in the background.
Stop finalized the partial file. A native Maestro restart check verified all five
parts again; Part 2 then produced a two-passage local Whisper preview. No transcript
was saved to personal history. In a separate forced-process-interruption check,
five completed parts remained byte-identical and the sixth retained a valid
1.2-second WAV checkpoint (1.456 seconds of PCM on disk). The app correctly
labelled the unfinished part interrupted.

The first Maestro playback attempt did not start the fixture. Audible acceptance
used the rendered QA button through WebView automation plus native OS consent;
restart, transcript and interrupted-state assertions passed Maestro. Evidence is
in `.test-runtime/mobile-parity-evidence/072-capture`. This is accelerated emulator
acceptance, not a physical four-hour endurance test. iOS cross-app capture and
automatic whole-session transcription remain open.

Final 0.72.0 acceptance: the complete `capture-segments.yaml` Android Maestro
flow passed consent, audible playback, rollover, Stop, process restart and native
file verification. Restart also avoids Android WebView's stale post-dialog
accessibility tree. Normal/QA builds and the signed development IPA use source
`91aec94d`; strict device signature and absence of QA fixtures in normal artifacts
were verified. Both normal apps were installed in place with the signed-in
15-show libraries retained. No personal recording, transcript save, provisioning,
store publication or desktop-daemon restart was performed.

## Download deletion — 0.71.1

Both native Maestro flows downloaded the original fixture, rejected a simulated
Drive-trash failure while preserving verified local audio/transcript/recap,
retried deletion, verified an empty saved index and confirmed the recording was
absent after process restart. These are isolated cloud mutations, not deletions
from the personal account. Current-remote versus older-saved file IDs and
account-switch guards have regression coverage. 820 shared UI tests pass; the
70 mobile tests remain unchanged from 0.71.

Normal/QA Android and iOS builds and the signed development IPA use source
`380861e6`. Both normal 0.71.1 apps are installed with their authenticated
15-show library preserved; strict device signature verification passes. Normal
artifacts exclude QA fixtures. Artifact hashes and source/install status are in
the ignored mobile manifest. No provisioning, store publication or main merge
was performed. This completes Drive download/disconnect/deletion acceptance,
not the remaining desktop feature parity work.

## Drive preservation — 0.71.0

Both native platforms completed an interrupted audio/transcript download without
disconnecting, then retried successfully. Their persistent audio, transcript and
synced recap passed native checksum verification and remained available after a
full process restart with the fixture connection and sync disabled. Opening the
saved episode played for 10 seconds on iOS and 17 seconds on Android. Switching
the fixture account did not expose the saved library. Both platforms rejected a
bad checksum and kept the connection when a fresh inventory failed.

These checks use original bundled media and an isolated broker/transfer fixture.
Native filesystem, hashing, playback and the real shared library/disconnect UI
are exercised; no personal Google connection or learning history is changed.
This does not establish a real Google full-vault restore or physical-device
performance. The earlier native HTTPS/FileTransfer check remains separate.

The iOS Maestro preservation and integrity flows pass. Android's UIAutomator
omits the dynamic error paragraph even while it is visible and present in the
WebView accessibility tree. Errors now have an assertive alert role, verified in
the browser AX tree. Android acceptance continued with the QA WebView's rendered
controls/text, native process restart and inspected screenshots; its Maestro
flow is not reported as passing. The initial iOS title selector was corrected to
include the episode button's metadata. Native screenshots live in the ignored
`.test-runtime/mobile-parity-evidence/071-*` folders.

70 mobile and 814 shared UI tests pass. Android JVM/lint and both native QA
builds pass. Native file hashing uses bounded 64 KiB reads and app-sandbox paths.
Normal iOS/Android builds and the signed development IPA pass from `7bfee172`.
Both normal apps are installed with the authenticated 15-show library intact;
the device bundle passes strict signature verification and declares 0.71.0.
All three normal artifacts were checked to exclude QA fixture assets.

A final normal Android check downloaded the real 4:49 / 66-line episode 193
through authenticated Google Drive, native FileTransfer, checksum verification
and persistent index publication. Its button changed to Downloaded. Only a local
copy was added: no playback, Drive disconnect, source deletion or learning event
was performed. This verifies the real transfer path separately from the isolated
disconnect checks. The manifest records all five artifact hashes and source.


## Expanded speech models — 0.70.0

Tiny, Small Q5, Medium Q5 and Large v3 Turbo Q5 each produced an original
English transcript through the native iOS and Android engines. Separate
selected-weight downloads and native verification completed for all four.
Turbo cancellation passed on both platforms. iOS also preserved Turbo in the
Reading import draft, previewed and saved its transcript, and played the saved
10-second audio with the expected duration. Native screenshots were inspected.

The 3 GiB Android emulator rejected Medium before download with a visible
memory error. The successful Medium and Turbo runs used the same emulator with
a temporary 4 GiB allocation and preserved app data. Their CPU inference is
slow; these checks do not establish physical-device performance. iOS simulator
memory accounting was corrected after the per-process iOS API returned zero.
Physical devices retain the per-process capacity guard.

62 mobile tests, Android JVM/lint, four Swift package tests and native candidate
builds pass. Model selection/download tests cover each immutable URL and cache;
resource tests reject low memory/storage before inference. The original Japanese
fixture produced the expected sentence, including 公園, on both platforms using
Small. The harness clips its actual 3.7-second duration; the initial ten-second
request was correctly rejected before inference.

Normal/QA iOS and Android builds and the signed development IPA pass from
`4da0d657`; the device signature and 0.70 privacy manifest were verified. Both
normal apps are installed with signed-in libraries visibly preserved. Android
is back at its usual 3 GiB allocation. After the cold restart it initially
reported `pkg=null`; reinstalling the identical APK in place and flushing guest
storage restored launch without clearing app data. The iOS launch screenshot
caught a transition; a fresh screenshot verified the fully rendered library.
No synthetic fixture entered personal history. Physical-device performance,
provisioning and full desktop parity remain unverified.


## Native CSV import and duplicate detection — 0.69.0

Both iOS Files and Android Downloads selected the original 49-byte CSV fixture.
Preview resolved its stored fixture identity, import preserved all 54 minutes in
11 unique chunks, and a second preview showed one imported record with the
Import 0 action disabled. Screenshots were inspected. All history stayed in the
isolated QA store; no personal Netflix or Savi history was imported.

iOS also recovered an existing queued import after the QA server gained the
missing `/v2/events/heard` and `/v2/events/flag` fixture handlers. Earlier playback
checks had blocked the shared queue at an unhandled QA route. Data was retained
through the rebuild and drained without clearing the app. Android's field test
now targets the input rather than its separate label. iOS Files selection uses
the document icon rather than the caption. These were QA harness issues, not
changes to the production import or queue contract.

## iOS Anki collection evidence — 0.69.0

The official-Anki synthetic modern collection loaded through native Files and
the bundled worker. Its preview showed one note, one card and the original
evidence date; explicit confirmation produced one compact entry in QA memory.
Cancelling Files retained the importer. Unit checks cover legacy packages,
scheduling preservation, malformed files, worker cancellation and account races.
55 mobile tests, 805 shared UI tests and all host typechecks pass. Normal and
QA iOS/Android builds and the signed development IPA pass from `7d85faa8`.
Both normal 0.69 apps are installed with signed-in sessions preserved. No
personal Anki refresh was performed.

Native iOS comprehension and production SRS acceptance also passed: reveal,
Good/Easy grading and session completion used only isolated fixture history.
The rendered answer and production screens were inspected.

These checks do not establish physical AnkiMobile export, large collection
performance or full desktop parity. See [Anki evidence](ANKI-EVIDENCE.md).

## AnkiDroid evidence and direct kanji — 0.68.0

Android passed native AnkiDroid permission denial/retry and the complete isolated
read/analyze/reduce/sync flow. One Reading fixture note and its one new card
remained unchanged across three reads; one entry reached QA memory only. The
production account was never used for a fixture evidence upload. Shared tests
cover account switches, delayed cloud JSON, stale snapshot rejection, scheduling
semantics, analysis completeness, byte limits and supplementary-kanji ordering.

Kanji and mnemonics render outside the examples disclosure on both Android and
iOS. Each native flow verified hidden examples, expanded them, and inspected
the resulting layout. Reading alignment-job recovery is integrated from its
separate task and covered by shared regression tests.

Validation: 803 shared UI tests plus the additional Unicode-order regression,
43 mobile tests, all host typechecks and Android JVM/lint pass. Normal and QA
Android/iOS builds and the signed development IPA pass from `3515f5ae`. Both
normal 0.68 installs preserve signed-in sessions; Android still shows an empty
personal capture library. No personal Anki cards or learning history changed.
iOS evidence import, large collection acceptance and the broader parity gaps
remain open. See [Anki evidence](ANKI-EVIDENCE.md).

## Android device capture and Reading controls — 0.67.0

Android passed explicit projection consent/cancellation, audio permission denial
and retry, original fixture playback capture, in-app Stop, background recording,
notification Stop, silent-source detection and account-change isolation. Captured
PCM is mono 16 kHz and 38.176 seconds, exactly matching saved metadata. Native
Whisper produced eight English preview passages, including the original fixture
speech. Tiny recognition errors remain visible for correction. No capture text
or audio was uploaded during acceptance.

Terminating the QA process while recording left an Interrupted entry on reopen,
with a playable 62.464-second checkpoint. A follow-on scroll to the background
fixture timed out after the permission assertions passed; this did not invalidate
the separate successful fixture/background/notification flows.

Quick sleep set/change/cancel, rewind-resumes-playback and half-speed sentence
replay pass on both iOS and Android.
Library on-device audio availability is checked in the same native flow. Shared
validation: 778 UI tests, 37 mobile tests, all host typechecks, Android JVM/lint,
and three Swift package tests pass. Normal/QA native builds and the signed
development IPA pass on committed source `45ba131a`. Both normal 0.67 installs
preserve authentication; Android shows an empty personal capture library while
QA recordings remain isolated. Physical devices, iOS cross-app recording,
protected streaming sources and long continuous transcription remain open.


## Precise native Reading selection — 0.66.0

Android and iOS selected 雨が止 across analyzer tokens, highlighted only those
characters, then selected 雨 and resolved its dictionary meaning. Dialog content
insets were visually checked. Android accessibility includes the disclosure
arrow; the flow matches its label suffix. One rerun hit an emulator System UI
ANR; after a non-wiping emulator restart the complete flow passed.

Thirteen focused shared tests, 37 mobile tests and all host typechecks passed.
Normal Android/iOS installs preserved signed-in sessions. Normal and QA native
builds and the signed development IPA passed. The declared iOS minimum now
matches the official Whisper binary at 16.4; the built IPA confirms 16.4.


## Native offline dictionary milestone — 0.65.0

Both native platforms installed the verified 8.8 MB JMdict dictionary, resolved
屋根裏 across adjacent analyzer tokens as “attic; loft”, and switched back to
屋根 (“roof”). The online dictionary was disabled in the isolated QA fixture.
After terminating and reopening the app, both loaded the stored pack and removed
it successfully while the book and its playback remained available. Native
module workers, custom asset schemes and IndexedDB persistence were exercised.

Long Reader settings previously scrolled their close action outside the viewport.
A shared sticky-header fix fails before/passes after in desktop, small-phone
Chromium and iPhone WebKit; transcript-preview regressions also pass. Native
iOS/Android scrolled to the dictionary settings and closed directly using the
visible header. Final checks: 767 shared UI tests, 37 mobile tests and all host
typechecks; normal/QA iOS/Android builds and signed development IPA pass.

## Native transcription milestone — 0.64.0

- Real native Whisper recognized original English QA speech on both iOS and
  Android. The complete Reading import, transcript preview and explicit save
  passed on both platforms. Small model recognition errors are visible for review.
- Both platforms downloaded and SHA256-verified the model from scratch. Native
  cancellation passed within the fixture's ten-second bound. Android initially
  failed this bound with unoptimized kernels; optimized kernels passed. One
  later run hit an Android input ANR before inference while the emulator was
  heavily loaded; a fresh process completed the flow. No physical-device
  stability claim follows from emulator acceptance.
- Shared preview edits survive close/reopen and do not reach the mock cloud until
  explicit save: Chromium desktop/small-phone and iPhone WebKit checks pass.
- 763 shared UI tests, 37 mobile tests, all host type checks, Swift package input
  tests, and Android JVM/lint checks pass. A desktop target incompatibility from
  the incoming study cache was fixed without raising its runtime requirement.
- Model hashes, limits, privacy and remaining gaps: [local transcription](LOCAL-TRANSCRIPTION.md).

## September 14 parity milestones — 0.62.0 / 0.63.0

This section supersedes earlier deployment and feature-gap statements below.
Normal native apps remained signed in throughout testing. No synthetic records,
Anki cards or grades were added to the personal Savi account.

- 0.62.0: both native apps passed synced-player annotation/dictionary/flagging,
  synthesis, native recap generation and playback; SRS comprehension and
  production directions, grading and summary; native sentence controls and
  installed-voice speech; Reading intensive playback, audio tail and night theme.
- Production Reading: imported the real four-sentence Episode 193 excerpt through
  Android Downloads with its WAV. Native sentence playback stopped at 4,960 ms;
  the cloud persisted that position. The normal iOS app synced and reopened all
  four sentences. Audio remained Android-local; iOS correctly requested audio.
- 0.63.0: native Reading generated an Anki `.apkg` with Japanese sentence,
  dictionary meaning, source title and a 96,044-byte, three-second PCM WAV.
  iOS system sharing passed; official Anki 26.9 imported its package into an
  isolated collection, preserved exact media bytes and created no duplicate on
  reimport. Android shared directly to AnkiDroid 2.24.1; its import overview
  confirmed one new note. The editor and card preview displayed the imported
  sentence, meaning, source and audio field. AnkiDroid uses only the QA emulator
  collection, with no AnkiWeb login.
- Automated checks: 756 shared tests passed before one additional desktop-export
  regression was added (all four focused export tests pass); 28 mobile tests,
  mobile typecheck and Android JVM/lint pass. Both QA native builds pass.
- Android HTML modal sheets render correctly but Maestro can retain the
  underlying WebView accessibility tree. Reading Anki controls were exercised
  using screenshot-observed coordinates; iOS passed text selectors. This is an
  unresolved accessibility acceptance limitation, not a full pass.

Evidence is retained locally under `.test-runtime/mobile-parity-evidence/`;
reproducible Anki importer check is `apps/mobile/scripts/verify-anki-package.py`.
Build source/hash/install provenance remains in `artifacts/mobile/manifest.json`.
The final 0.63.0 normal builds are recorded there once rebuilt.

## Earlier 0.61.0 acceptance

Tested September 13–14, 2026 in `codex/native-mobile`. This branch integrates the
Reading work (PR 60), Spotify app changes (PR 59), and visible AI-generation action
(PR 58). It does not merge or deploy those PRs. The normal native app uses the
existing Savi cloud and Supabase account. A separately identified QA app supplies
synthetic local records and audio; it cannot write the personal cloud account.

## Build and install

See [mobile README](../../apps/mobile/README.md) for reproducible builds and
installation. Outputs are under `artifacts/mobile/app` and `artifacts/mobile/qa`.
The artifact SHA256s, source revisions and distribution limits are recorded in
`artifacts/mobile/manifest.json`. Final mobile functional source is `e480a92f`; the desktop artifact uses
`bcd370c3` because subsequent changes only affect native styling and QA reports.
Android APKs use a development debug certificate. iOS Simulator ZIPs use ad-hoc
signing, required for working Keychain writes in the simulator. Neither is a
store release. Normal and QA packages use different bundle IDs and URL schemes;
both native builds reject a mismatch with the synced web bundle identity.

## Verified automated checks

| Check | Result and evidence |
|---|---|
| Shared UI after Reading integration | 739 tests / 81 files pass on final candidate; `/tmp/savi-native-candidate-ui.log` |
| Returned session-restore error and retry | 1 additional test passes; `/tmp/savi-native-auth-restore.log` |
| Native TypeScript layer | 13 tests / 4 files pass; `/tmp/savi-native-final-candidate-unit.log` |
| Cloud mobile study + Reading | 8 integration tests pass; `/tmp/savi-native-final-cloud.log` |
| Desktop Drive sync | 29 tests pass after excluding Reading audio from the capture index; `/tmp/savi-native-drivesync-test.log` |
| Android native helpers | 4 JVM tests pass: sandbox aliases/escapes and large JSON epoch deadlines |
| Android lint | Pass after minimum API and theme fixes; `/tmp/savi-native-deadline-checks.log` |
| Bundle identity guards | Both platforms build the matching QA identity; mismatched normal identity is rejected |
| Final combined browser suite | 144 Playwright checks pass across 320px phone, iPhone WebKit, Android, landscape, tablet and desktop; 12 opt-in local-audio/model cases skipped; `/tmp/savi-native-final-browser-suite.log` |

The final combined browser suite includes the integrated reader. The separately
completed [Reading visual audit](../reading-visual-qa.md) adds 109 distinct passing
browser checks across six viewports: reader state, imports, PDF extraction, JSON
export/audio replacement, and one real desktop Tiny Japanese transcription. Five
non-desktop transcription cases were skipped. These are not claims that desktop
alignment or transcription was verified on a phone.

## CI availability

The final push (`46d7f8f7`) was blocked before execution by GitHub Actions:
“recent account payments have failed or your spending limit needs to be
increased.” The annotation appears on the native, TypeScript, browser, Rust and
cloud jobs. Billing was not changed. Earlier integrated commits passed native
iOS/Android, TypeScript, browser, macOS Rust and cloud checks. The Windows run did not
finish before the final push superseded it, so final Windows CI is unverified.
Local final native builds and the acceptance results below remain valid.

## Native rendered acceptance

Hardware used: iPhone 17e Simulator / iOS 26.5, Pixel 6 emulator / Android API 36, plus
an isolated Android emulator configured to 320 logical pixels wide. No physical
phone acceptance is claimed.

| Flow | Evidence |
|---|---|
| Normal app launch | Real AuthGate sign-in screen installed and rendered on both platforms |
| Native storage/network | Keychain or encrypted KeyStore credential round-trip/removal, native filesystem, HTTPS and file transfer checks pass on both platforms |
| Imported audio | Real blob materialization and native decode/playback pass on both; Android path canonicalization regression fixed |
| Foreground clip | Native bounded clip stops near 5s on both platforms |
| Background playback | 30.26s spoken sample continues with app backgrounded and ends on both platforms |
| Review | Native show-answer, dictionary-rich details, synthetic learning transitions and review selection pass on both platforms |
| Teaching preferences | Additional unknown word, text entry, keyboard dismissal, regeneration and saved success message pass on both; final flows `/tmp/savi-final-ios-ui2.log`, `/tmp/savi-final-android-review4.log` |
| Reader on both platforms | Native WAV, pause at 3s, continue to 7s, night colors pass; Android hardware Back closes settings. `/tmp/savi-final-ios-ui2.log`, `/tmp/savi-final-android3.log` |
| Final iOS safe-area/reader acceptance | Compact header, study sheet below status bar, sentence mode and in-sheet Save confirmation pass; `/tmp/savi-native-safearea2-ios.log` |
| Final Android reader visual fixes | Sentence mode, 3s/7s native boundaries, night colors, narrow Next, Back dismissal and in-sheet Save confirmation pass; `/tmp/savi-native-safearea2-android.log` |
| Final Android power/deadline regression | Wake-lock/idle bridge build preserves the 12s background boundary and sleep near 10s; `/tmp/savi-native-candidate-android-background.log` |
| Android CSV picker | System Downloads selection, loaded synthetic filename and enabled Preview import pass; `/tmp/savi-native-final-csv-retry.log` |
| Rotation | Landscape renders and returns to portrait on both platforms; `/tmp/savi-final-ios-timers.log`, `/tmp/savi-final-android3.log` |
| Background deadlines on both platforms | After Home and 12s in background: dynamic boundary stops at 12.0s; native sleep stops near 10s; `/tmp/savi-native-ios-background-final.log`, `/tmp/savi-native-android-sleep-fixed2.log` (Android boundary in `/tmp/savi-native-android-background-final.log`) |

Selected rendered evidence: [Android 320px reader](screenshots/android-reader-320.png),
[iOS reader](screenshots/ios-reader.png),
[iOS teaching preferences](screenshots/ios-teaching-preferences.png),
[Android word-save confirmation](screenshots/android-reader-word-saved.png),
[iOS word-save confirmation](screenshots/ios-reader-word-saved.png),
and [Android CSV loaded](screenshots/android-csv-loaded.png).

Screenshots and Maestro command traces are retained under
`.test-runtime/native-qa/`. Executable flows live in `apps/mobile/qa/flows/`.
Timer start/finish flows must be separated by at least 12 seconds while the app
stays in the background; `node apps/mobile/scripts/check-background.mjs DEVICE_ID`
enforces that interval. Running them immediately one after another does not
establish background deadline behavior.

## Fixes found through native testing

- Registered the custom iOS bridge in SceneDelegate; otherwise launch was blank.
- Signed simulator bundles so Keychain storage works.
- Used the original bound WebView fetch for imported blob URLs; native HTTP
  cannot resolve those URLs.
- Canonicalized both Android app-data root and media path before sandbox checks.
- Waited for native decoding/initial seek before an early Play request.
- Kept sentence endpoints and sleep deadlines in native playback engines. The
  Android epoch-millisecond bridge regression was found by actual playback:
  Capacitor getDouble ignores JSON Long values; deadline decoding now accepts
  finite Numbers and preserves large timestamps.
- Avoided unchanged position updates from paused Android playback. A
  [Media3 local wake lock](https://developer.android.com/media/media3/exoplayer/hello-world)
  keeps the CPU available only while playing for native boundaries/deadlines;
  physical-screen-off acceptance is still required.
- Kept authenticated children mounted during token refresh and surfaced restore
  failures with retry. Native caches and queued activity remain account-scoped.
- Used a compact Next label at 320px so the reader continuation control does not
  clip its text; its full accessibility label is unchanged.
- Removed duplicate native reader header safe-area padding and constrained tall
  top-layer study dialogs below the iOS status bar. Native overrides take
  precedence over lazy-loaded shared reader CSS.
- Corrected automation that scrolled away from the preferences success message,
  or looked for transient Pause after a short sentence had already ended.

## Remaining external acceptance

- iOS native CSV selection remains unverified; Android native selection and the
  shared preview UI passed. Native JSON export and long imported-document
  performance still need device acceptance.
- Authorized sign-in passed on Android emulator 5554 and iPhone 17e. Both
  loaded the real 15-show library; native Drive downloads and transcript loading
  passed. Android also loaded Review (52 episodes / 47 ready items), Settings
  and Stats. Today's Stats remained empty and the local learning-event queue
  remained zero. Review's existing auto-discovery preference triggered a scan;
  its final quota remained 0/10 used, with no grading or fabricated listening.
- Authenticated GET and POST `/v2/reading` returned 404 on the public service.
  The Reading task owns the backend rollout; no cloud deployment was performed
  from this task. The integrated UI now distinguishes unavailable Reading sync
  from an empty collection. Cross-device Reading writes and prolonged offline
  token refresh remain unverified.
- Android sign-in passed with the corrected 3 GB emulator configuration. The
  user explicitly authorized using emulator 5554 for this signed-in QA run;
  its normal-app session and data were preserved during APK replacement.
- Headphones, real incoming-call interruptions, OS eviction, long background
  sessions and physical-phone battery behavior remain device acceptance work.
- Imported Reading audio is a local disposable native playback copy; desktop
  capture, optional alignment runtime and local AnkiConnect remain desktop tools.
- A development iPhone IPA builds and passes strict signature verification with
  the existing STYLESGO LLC Apple development certificate/profile (expires
  August 31, 2027). That profile contains one device and **does not include the
  currently listed Khalifa iPhone 13 Pro**. The phone is unavailable. Its device
  provisioning must be updated when connected before installation; this is not
  an installable-on-any-iPhone or App Store artifact. No registration, agreements
  or provisioning changes were made. Store release/disclosures remain undone.
- The desktop capture was active during this work. No installed desktop app,
  daemon or extension was replaced/restarted to test the combined artifact.

## Authenticated fragmented-recording regression (September 14)

A real Drive recording downloaded successfully but Android framework MediaPlayer
failed with no duration / not seekable and a decode error. Its AAC-LC payload
was nonsilent (-24.3 dBFS mean, -8.1 dBFS peak); the container uses the daemon's
`+cmaf` / two-second fragments with a trailing `mfra` index. Desktop capture and
Drive originals were left untouched.

Android now uses Media3 ExoPlayer 1.11.0 inside the existing foreground service,
with the existing media session, audio focus, native boundaries and sleep timer.
Only canonical files within the app sandbox are accepted. Each load owns a
fresh player and ignores stale callbacks. Initial seek completes before ready;
pausing also cancels a pending play while a seek buffers.

The synthetic `qa-fragmented-audio.m4a` is the existing spoken QA asset remuxed
with `ffmpeg -i qa-audio.m4a -c:a copy -movflags +cmaf -frag_duration 2000000
qa-fragmented-audio.m4a`. It contains no personal media. The new native flow
checks a 12.5-second initial seek, stopping at 14.5 seconds, a second seek to
21.5 seconds, and stopping at 23.5 seconds, plus the complete recording duration.
It failed on the old engine (`/tmp/savi-native-cmaf-baseline.log`) and passed on
Media3 (`/tmp/savi-native-cmaf-media3.log`). Unfragmented imported audio and the
native reader/study flow also passed (`/tmp/savi-native-media3-regression.log`).

Final functional build `fdf1e144` passed Android fragmented playback, timed clips
and reader/study (3/3 flows), plus 12-second background clip and ~10-second sleep
(`/tmp/savi-native-media3-final.log`, `/tmp/savi-native-media3-background.log`).
iOS fragmented playback and reader/study passed 2/2
(`/tmp/savi-native-cmaf-ios-final.log`). Android four JVM tests and lint pass;
13 native TypeScript tests and the integrated Reading repository/browser retry
regressions pass (6 + 6). The normal Android/iOS builds, both QA builds and the
existing-profile development IPA were regenerated; strict IPA app signature
verification passes. The local artifact manifest records their hashes and source.

The original downloaded Android recording also passed a direct native-engine
probe from the Library screen, outside the learning-event-producing player view:
50.002-second duration, initial position 12.500, stop at 14.665, second seek
25.500, stop at 27.642. Native state reported playback; this is emulator engine
verification, not physical-speaker acceptance. The probe made no network
requests and left the learning-event queue at zero. The file's decoded PCM was
independently verified nonsilent above. iOS downloaded and loaded the current
real episode and transcript without error; sign-in survived replacement builds
on both platforms. The updated Reading unavailable state was visually checked
on signed-in iOS. Production Reading sync still requires the separate rollout.
