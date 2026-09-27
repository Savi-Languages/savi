# Shared Reading / Re-listen word study

2026-09-27. Local client delivery only; no merge, backend deployment, schema
change, or live traffic promotion.

## Implementation

- Both pages render `WordStudyDialog`: offline/cached definitions, longer
  expressions, selectable phrases, translations, kanji/mnemonics, Save,
  Learn, Mark known, and Anki export.
- Re-listen adapts the displayed subtitle group into dialog context without
  uploading a synthetic Reading book. Review items retain the real episode ID.
  Repeated words retain their exact text offset. Missing word-level timings
  are not invented; audio export uses the original grouped sentence.
- Stale analysis for the tapped cue is rejected rather than selecting a
  different fallback token. Native blob audio uses the browser transport.
- Android subtitle boundaries report pause, not whole-episode completion.
  Sentence replay clears the earlier tap-to-define boundary before seeking.
  Both bugs have regressions observed failing before the correction.

## Test isolation and reproducibility

- Synthetic study writes and deck generation use only the separate
  `com.savilanguages.mobile.qa` app / `dev:mobile-qa` fixture account.
- `apps/web/e2e/native-word-study.mjs` connects to an installed QA WebView,
  refuses to run without the QA banner, exercises real shared controls and
  native audio, and checks for a newly generated native Anki package.
  Forward the app's `webview_devtools_remote_<pid>` socket with ADB and pass
  the CDP URL plus an output directory. On Pixel, pass `--no-screenshots`
  and capture screenshots through `adb exec-out screencap -p`: its CDP
  screenshot call timed out, though DOM actions worked.
- The older Maestro AX route exposed stale/off-screen sheet content. The
  direct WebView integration test verifies the actual controls; it is not a
  substitute browser viewport. Native chooser and package contents are
  checked separately.
- Fixture gaps fixed during testing: POST bookmark responses, decoded
  Japanese review IDs, and original sample-audio serving for Anki export.
- Claude CLI read-only critique produced no response within ten minutes;
  it was stopped. Source review and regression/device evidence were used.

## Verification record

- Shared UI typecheck passed; full UI suite **975 passed**, mobile suite
  **99 passed**.
- Emulator `Savi_Mobile_Small_QA`, `emulator-5556`: initial full dialog flow
  passed Save, Learn, known-color update, native sentence replay/main resume,
  and original-audio `.apkg` generation. ZIP contained a collection database,
  media mapping, and a 96,044-byte WAV. Android's share chooser opened.
- Native `PlaybackResumptionTest` class: `OK (12 tests)`; the separate
  external-process restart scenario is skipped without its phase argument.
  The boundary regression failed on the previous APK and passed after fixing
  pause-vs-EOF semantics. Existing auto-next/sleep/resumption checks passed.
- Pixel exposed competing tap/replay boundaries on delayed native clocks;
  `PlayerSentencePreview.test.ts` reproduced the earlier 3,300 ms stop and
  verifies the handoff to the complete 5,000 ms sentence boundary.
- Regular `/Applications/Savi.app`: shared definitions, kanji/mnemonics,
  cached lookup, Anki fields, and advancing audio observed. User data was
  preserved; previous 0.78.2 bundle backed up before replacement.

## Final retest and installed identities

Runtime source `faa91827` (0.78.3 local branch iteration; not a new published
release). Both emulator and Pixel QA tests passed Save, Learn, known-color
update, full 2–5 second sentence replay, main Play continuing from **5,000 ms**,
and original-audio Anki export. The Pixel native chooser opened with a newly
generated 77,937-byte deck. No card was imported into the personal Anki deck.

The regular Pixel app was replaced with `adb install -r` (no clear/uninstall).
Its installed APK SHA-256 matches the built artifact:
`c10ed1fc03121d4139f3f0fb31204b16cdb3bf48a7aa9a3dbfd87ad31b8e6e7f`.
It retained the 18-show library and the current Grand Maison Tokyo episode at
**2,255,597 ms (37:36)**. Opening 従業員 on that retained episode showed the
offline definition, kanji/mnemonics, and all three study actions. Left paused
with that dialog visible. Personal vocabulary was not changed by testing.

Final regular desktop executable SHA-256:
`d70d9899468a79f4caf7dd738bc4b6e538f13d1eebfc2d903cac4e6378de0acb`.
The build embeds `SAVI_GIT_SHA=faa91827`; `/Applications/Savi.app` was relaunched
and its signed-in 18-show library verified. Shared dictionary and advancing
audio were exercised on the earlier `ef145ba7` candidate in the same turn.
The desktop source-audio error also seen before this upgrade recurred after
brief playback on that candidate; this dictionary change does not claim to
resolve that separate desktop streaming issue.

Device screenshots and generated QA decks are under
`/tmp/savi-word-cdp-emulator/` and `/tmp/savi-word-cdp-pixel/`.
The QA phone app was force-stopped and the task-owned emulator shut down after
testing. Recoverable app/APK backups are under
`/Users/khalifaibrahim/Projects/savi-rollout-backups/20260927-shared-dictionary/`.
