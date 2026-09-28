# Default sentence translations in word dialogs

2026-09-27. Runtime source: `27e0bf9f2` (local 0.78.3 iteration).
No backend, database, merge, or production deployment changes.

## Behavior

- Reading and Re-listen use the shared `sentenceTranslation` account preference,
  defaulting to true when missing from older preferences.
- The dialog translates the full sentence, independently of the page's
  transcript/passage translation toggle. Existing page display choices remain
  unchanged.
- Both settings panels expose **Sentence translation in word dialogs**.
  An explicit false value persists locally and through the existing settings API.
- Cached sentence translations are reused; the dictionary can render while the
  translation is retrieved. This does not pretranslate the entire transcript.

## Automated verification

- UI TypeScript check passed after correcting the test fixture's provider field.
- Focused preference and shared-dialog tests: **11 passed**. They cover full
  sentence input, cached reuse without an AI call, disabled behavior, saved and
  synced preferences, dictionary actions, sentence playback, and Anki export.
- Installed-WebView runner: `apps/web/e2e/native-sentence-translation.mjs`.
  It requires the QA banner before interacting and exercises both real views.
  Synthetic tests never use the signed-in personal app.

## Build artifacts

- Normal Android APK SHA-256:
  `7721df736d7ed48c7a49f18b694456efa48b7231d4ade6150bcb65bf553d5574`
- QA Android APK SHA-256:
  `19a68a7607c7723c1621df7e7d11022365b8d93d2b1c75f9ed6582d9eee2b7da`
- Artifact directory: `/tmp/savi-settings-recovery.O36oif/artifacts/mobile/`.
- Previous desktop bundle preserved at
  `/Users/khalifaibrahim/Projects/savi-rollout-backups/20260927-sentence-translation/Savi-before-default-translation.app`.

## Device verification

Incomplete; do not treat the APK builds or unit tests as a device pass.

- Installed the QA APK on isolated `Savi_Mobile_Small_QA`, `emulator-5556`.
  The runner confirmed the Re-listen setting was checked and opened a word
  with transcript translations disabled. Its five-second translation assertion
  timed out; a later screenshot showed the expected full-sentence English
  translation, behind an Android app-not-responding dialog.
- A retry with a 30-second assertion allowance was blocked by **System UI
  isn't responding**. No complete Re-listen persistence or Reading pass was
  obtained. Both app and system ANRs occurred under severe host memory pressure;
  this run cannot establish normal-device performance.
- Tried isolated emulator runs with the desktop compiler paused, reduced
  resolution, and different memory/renderer configurations. Stopped the test
  emulator after repeated system ANRs and resumed the desktop compiler.
  Aside and its job-application work were left untouched.
- The QA AVD still has temporary `540x1200` / `210` display overrides. Reset
  with `adb -s emulator-5556 shell wm size reset` and `wm density reset`
  during the next usable emulator session. No personal emulator data was reset.
- Pixel reconnected on 2026-09-28 (`37221FDJH0045P`, authorized). The regular
  phone app has not been replaced: installed version is still 0.78.3, last
  updated 2026-09-27 13:19:41. Emulator-first gate remains in effect.
- Desktop release build finished successfully after 41m 57s. Installed the
  normal app at `/Applications/Savi.app` on 2026-09-28, preserving the backup
  above and all account/library data. Installed executable SHA-256:
  `28893d7636b064475954b5396802e563a1995fc86321487aa833ae2b2745f9ee`.
  This matches the built artifact; its embedded source revision is `27e0bf9f2`.
  Confirmed the launched process used `/Applications/Savi.app/Contents/MacOS/savi`.
  Window inspection repeatedly timed out under host load (load average reached
  79), so desktop feature interaction remains unverified. Closed only Savi
  before another isolated emulator attempt; no Aside processes were changed.
- The 2026-09-28 isolated emulator retry had no Android activity service after
  6m 38s, with no desktop/compiler competing. Requested 1536 MB, but the Android
  image enforces a 2048 MB minimum. Stopped the emulator without resetting its
  data. Asked whether isolated QA on the connected Pixel may replace the
  emulator-first gate; no mobile install performed while awaiting that choice.
- Subsequent emulator-only retry on 2026-09-28 reduced the AVD's boot-time
  physical display to 540x1200 at 210 dpi (same logical size), with 2048 MB,
  four cores, no window/audio/snapshots, and software rendering. Host load
  average was 171 at start. ADB remained offline after several minutes; no
  application assertions could run. Stopped only this emulator and restored
  the AVD config's original 1080x2400 / 420 values. The earlier Android `wm`
  overrides remain to be reset in a future usable session. Aside was untouched.
