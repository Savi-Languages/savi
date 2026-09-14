# Reading visual QA — September 14, 2026

The shared reader was exercised in the local QA app, with the public Ondoku reader used as a live visual reference. This report covers the reading feature set, not a production deployment or a native-device acceptance sign-off.

## Fixes from the visual audit

- Chapter headings now sit above passages instead of competing with the first sentence for width.
- Short passages use compact, stable play/bookmark controls. Touch users can access them without hover, and hover no longer moves the text.
- Replay actions have readable labels; sentence-by-sentence mode is available beside the player. The header uses less vertical space, especially in landscape.
- Contents has a visible Go action and rejects empty, fractional and out-of-range passage numbers.
- Imported text remains tappable when evidence contains no lexical annotations. This fallback preserves the original text and does not invent knowledge status or audio timing.
- The isolated preview no longer substitutes the rain definition or translation for unrelated imported words.
- Empty dictionary results explain the missing entry; failed lookups have an explicit retry action.
- Save/Learn confirmations appear inside the dictionary sheet. Reader notices are temporary and do not intercept page-navigation clicks.
- Anki retry failures remain visible inside Settings and are not erased by unrelated background progress saves.
- Empty search offers Clear search. WebKit settings dropdowns maintain a 44-pixel minimum touch height.

## Evidence and coverage

Six browser configurations: 320×740 Chromium, 390×844 WebKit, 412×915 Chromium, 844×390 Chromium, 768×1024 WebKit and 1280×900 Chromium.

The real episode example is a locally imported Trillion Game S01E02 excerpt with 65 subtitle passages and 178.778 seconds of audio. Its first sentence played and paused at 2.369 seconds in sentence mode. Episode files remain local and are not committed.

| Feature | Evidence from this audit |
| --- | --- |
| Reader layout, wrapping, chapter hierarchy, passage controls | Live episode screenshots plus phone, landscape, tablet and desktop screenshot review |
| Read/Listen modes, independent position, page navigation and resume | Browser interaction checks, including reopening persisted progress |
| Contents, bookmarks, chapter navigation and passage Go | Browser checks, invalid-input regression, original short-story navigation |
| Play/pause, previous/current replay, back 10 seconds, half-speed replay | Browser interaction checks; half speed restores the chosen 1.5× rate after replay |
| Sentence pause/Continue | Browser checks and real episode boundary verification |
| Sleep timer and cancellation | Browser interaction checks, five-minute activation and cancellation |
| Furigana, night colors and separate font sizes | Browser checks and screenshots; preferences survive reopening |
| Word lookup and original-text preservation | Imported-episode interaction, dictionary regression checks, unit tests |
| Dictionary empty/error recovery | Forced isolated failure followed by successful retry; no-entry message |
| Translation and study sheet | Original sample translation and word actions tested in the isolated API fixture |
| Save, Learn and Mark known | Browser interaction checks against the isolated fixture; visible success feedback |
| Anki card type, deck and audio options | Settings interaction and screenshot review |
| Unavailable Anki / pending retry | Failed export remains queued; retry error remains visible during progress sync |
| Library search, finished state, archive and restore | Full browser interaction flow and screenshots |
| TXT, Markdown, SRT, VTT and aligned JSON import | Visible-form browser imports; malformed JSON recovery; chapter rendering |
| PDF extraction | Real PDF parsed by the browser PDF worker in all six configurations |
| Local audio transcription | Real Japanese audio transcribed with the Tiny model on desktop; text and nonzero timings verified |
| JSON export and audio replacement | Browser checks verify exported text/timing and persistence of replacement audio |
| Accessibility and responsive operation | Labeled controls, keyboard-capable form submission, native dialog focus behavior and viewport checks |

Across the completed runs, 109 distinct browser checks passed: 72 reader/state checks, 18 format imports, 6 PDF extractions, 12 export/audio-replacement checks and 1 desktop transcription check. Five non-desktop transcription cases were intentionally skipped. The browser suites cover the reader, import, export and failure states. Screenshot artifacts are local under `.test-runtime/reading/visual/<project>/`. The behavioral regressions were first observed failing before the corresponding fixes. The UI suite passed 732 tests with two workers; UI/web typechecks and the production web build passed. An earlier full-suite run under heavier parallel load timed out in an unrelated Immersion Studio test; both its isolated rerun and the complete two-worker rerun passed.

## Ondoku reference explored

Visited the book reader and episode reader, library All/Reading/Finished filters, empty state, and Add Book sheet. Inspected audio import, optional aligned JSON/PDF, metadata and Whisper model options. Exercised reading/night modes, separate font-size selection, playback and speed, sentence mode, smart replay menu, sleep activation/cancellation, and the word dictionary sheet. Inspected readings, definitions, frequency/JLPT presentation, kanji/RTK and mnemonic sections, and word/sentence card actions.

The reference offered sign-in and reported its audio clip server offline. No real Anki cards were created, credentials changed, or books uploaded there. Temporary night/read-mode/font/speed changes were restored; the original reader remains open.

## Limits that remain explicit

- The local QA surface isolates account writes, AI and dictionary services. It proves UI behavior and recovery, not live provider quality, production learning records, multi-device sync or a real Anki export. Its dictionary includes only a few labeled test samples; unavailable examples are not fabricated.
- Browser fallback Japanese segmentation is approximate when the server supplies no lexical annotations. It cannot provide true morphological lemmas or word timing.
- Local acoustic alignment had already been exercised in the reading implementation work; this visual pass inspected its unavailable-runtime state rather than restarting the normal capture daemon.
- Tiny transcription ran on desktop. The other five model tests are intentionally skipped; larger model downloads and mobile transcription performance are not certified by this audit.
- Drive authorization, live AI generation, native background playback and device installation belong to the combined native acceptance run. These fixes were handed to that task without changing its playback bridge, Drive fixes, narrow-screen Next override or release state.

## Reproduce

With the local QA server running on port 5297:

```sh
SAVI_QA_PORT=5297 pnpm --filter @savi/web exec playwright test reading
pnpm --filter @savi/ui exec vitest run --maxWorkers=2
pnpm --filter @savi/ui typecheck
pnpm --filter @savi/web typecheck
pnpm --filter @savi/web build
```

The transcription and replacement-audio checks require the original local speech fixture and `RUN_READING_MODEL_QA=1`. They are opt-in so ordinary CI does not depend on a model download or a private workstation path.
