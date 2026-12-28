# Reading visual QA — September 14, 2026

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](../README.md#which-docs-to-use)

The shared reader was exercised in the local QA app, with the public Ondoku reader used as a live visual reference. This report covers the reading feature set, not a production deployment or a native-device acceptance sign-off.

## Fixes from the visual audit

- Chapter headings now sit above passages instead of competing with the first sentence for width.
- Passages have one stable touch handle. It opens sentence play/bookmark/study actions; tapping a word opens the meaning sheet. Text no longer changes width on hover.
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

The initial layout example was a locally imported Trillion Game S01E02 excerpt with 65 subtitle passages and a 178.778-second audio container. **Correction after the user reported no sound:** that clip decoded to digital silence. Its timer advanced and paused at 2.369 seconds, which demonstrated timing behavior but did not prove audible playback. The source capture segment was also silent; no reader playback defect was identified from this report.

The silent QA import was archived and replaced with a 13.090-second, four-passage excerpt from Nihongo Storytime episode 193, パリ旅行. Its source is the saved Savi Spotify capture `spotify_episode_6j82LdlvAIfl8HMzk2Cw8B/s6.wav`: original media position 358.647 seconds, capture rate 1.0, trimmed from source offset 0.823 through 13.913 seconds. The matching subtitle interval is 359.470–372.560 seconds, rebased to zero; only inter-character spaces were removed from the supplied Japanese subtitle text. FFmpeg measured mean volume −20.6 dBFS and peak −4.9 dBFS. Local Whisper Tiny recovered the spoken Japanese with recognition errors, independently confirming speech content. Episode audio, aligned JSON and ASR output remain local under `.test-runtime/reading/episode-example/` and are not committed.

| Feature | Evidence from this audit |
| --- | --- |
| Reader layout, wrapping, chapter hierarchy, passage controls | Live episode screenshots plus phone, landscape, tablet and desktop screenshot review |
| Read/Listen modes, independent position, continuous scrolling and resume | Browser interaction checks, including reopening persisted progress |
| Contents, bookmarks, chapter navigation and passage Go | Browser checks, invalid-input regression, original short-story navigation |
| Play/pause, previous/current replay, back 10 seconds, half-speed replay | Browser interaction checks; half speed restores the chosen 1.5× rate after replay |
| Sentence pause/Continue | Browser timing checks; replacement podcast decoded-signal and sentence-boundary regression |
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

The audio correction adds an opt-in episode regression that decodes the actual blob loaded by the browser and requires both a nontrivial peak and sustained RMS signal before testing sentence playback. The original Trillion Game file fails with a decoded peak of zero; the replacement passes in all six browser configurations, including its first sentence pausing at 4.960 seconds. These six additional checks bring the completed distinct browser checks to 115. Web typecheck also passed after the correction. This guards against silent QA media; it does not certify physical speaker output or the original capture pipeline. The replacement was also imported and played in the user's open in-app browser, then verified to persist after reload.

## Ondoku reference explored

Visited the book reader and episode reader, library All/Reading/Finished filters, empty state, and Add Book sheet. Inspected audio import, optional aligned JSON/PDF, metadata and Whisper model options. Exercised reading/night modes, separate font-size selection, playback and speed, sentence mode, smart replay menu, sleep activation/cancellation, and the word dictionary sheet. Inspected readings, definitions, frequency/JLPT presentation, kanji/RTK and mnemonic sections, and word/sentence card actions.

The reference offered sign-in and reported its audio clip server offline. No real Anki cards were created, credentials changed, or books uploaded there. Temporary night/read-mode/font/speed changes were restored; the original reader remains open.

## Limits that remain explicit

- Live native follow-up found `GET` and `POST /v2/reading` returning 404 on `savi.tianxiaocao.com`, while sign-in and existing account services succeeded. The deployed backend was `fe13e492` (`savi-cloud-00033-wm5`), which lacks the reading routes. Local QA success does not mean these routes are deployed. The shared UI now distinguishes missing reading service from a missing book, hides the misleading empty-library onboarding after load failure, avoids duplicate sync actions, and supports retry. Six new failure/recovery browser checks passed after reproducing the original failure. Production reading still requires deployment of the backend in this branch.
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

Set `RUN_READING_MODEL_QA=1` to test on-device transcription with the Japanese speech clip bundled in the mobile QA app. The first run downloads the Tiny model.

Run the decoded-signal regression against local episode files (paths must be absolute):

```sh
SAVI_QA_PORT=5297 \
SAVI_READING_EPISODE_AUDIO="$PWD/.test-runtime/reading/episode-example/paris-trip.wav" \
SAVI_READING_EPISODE_TRANSCRIPT="$PWD/.test-runtime/reading/episode-example/paris-trip.json" \
pnpm --filter @savi/web exec playwright test reading-episode.spec.ts
```


## Follow-up after the user rejected the initial parity claim

The earlier passing checks did not establish Ondoku-level usability. A new side-by-side inspection drove the following changes:

- Continuous passage loading replaces 24-passage pagination. Distant jumps render nearby passages; loading earlier text preserves the viewport. Long-book QA imports 400 sections and checks distant navigation without rendering the entire book.
- A compact header and Japanese serif text replace the transcript-style hierarchy. Each passage has one handle; playback/bookmark actions live in the sentence sheet. Book covers retain full titles instead of cutting at ten characters.
- Intensive pause exposes Replay / Continue / Study. A failing unit regression proved adjoining boundaries previously selected the following sentence. The player now retains the just-heard sentence for highlighting, replay and study.
- Partial word timing no longer disables lookup for the rest of the sentence. Untimed words remain untimed.
- The meaning sheet sits at the bottom on phones, shows definitions before utilities, and keeps primary study actions fixed while its body scrolls. Extra kanji and AI sections expand on demand.
- Settings group display and listening choices and move source attribution into an expandable section.

Verification during this follow-up: 90 browser checks across six layouts; then 42 focused checks including distant reading jumps and both first/second sentence study using the actual Paris-trip recording; then 39 dictionary/resume/replay checks on narrow Chromium, iPhone WebKit and landscape after the sheet redesign. Eleven focused player/token tests and shared UI type checking passed. Live CUA inspection covered the updated library, reader, episode pause controls and dictionary on a 390px screen. Counts describe these runs, not a claim that native/production parity is complete.

Final follow-up validation: 48 browser checks passed across six layouts after style consolidation (six opt-in audio replacements skipped in that run), followed by 36/36 with the audio-replacement fixture enabled and expanded kanji/example coverage. Shared UI and web type checks plus the production web/service-worker build passed. The live public Reading endpoint was rechecked and still returned HTTP 404. That response, native integration, physical audio output, and real authenticated cloud synchronization are not covered by the synthetic UI pass.

Playback completion and native-export follow-up: eight player unit tests pass, including untimed audio after the final aligned sentence and completion without restarting. The real episode test now proceeds through every sentence and the final Done action on all six browser configurations. Reading JSON export uses the shared host-aware export function, preserving ordinary browser downloads and allowing the native save/share sheet. Its failure/retry regression passed in six configurations; WebKit filenames are compared after Unicode normalization. Production deployment and actual native Reading export acceptance remain separate steps.

Build provenance: this checkout lacks web Supabase environment values, so an ordinary optimized build removes the signed-in app behind the missing-configuration screen. A separate compile-only build supplied a synthetic `.invalid` auth URL/public key; it passed and its output contains the updated reader/export/completion code. That artifact is marked QA-only and kept under `.test-runtime/reading/auth-build-smoke-20260914`, outside the deployment output path. No signed-in production web deployment is claimed.


### Production backend follow-up — September 14

The historical 404 blocker above is resolved: after explicit user approval, the reviewed backend deployed as `savi-cloud-reading-e6dba3bf` and received 100% of production traffic. Signed-in Android-session Reading and dictionary checks returned 200 on the tagged revision before the switch; normal-domain source/health/auth checks passed afterward. See [rollout evidence](../operations/reading-cloud-rollout.md). Native visual/intensive/audio-tail/night-theme flows passed on both iOS and Android, and iOS reader export saved a valid JSON file. Normal-domain acceptance then passed: the real Episode193 JSON/WAV imported through Android Downloads; native speech playback stopped at4,960ms and production persisted that position; the signed-in iOS app synced and reopened all four sentences. Audio remained local and iOS correctly asked to attach it. No synthetic learning events were created.


### Dictionary preview and Anki layout correction

The user screenshot exposed two issues: the inline Anki checkbox class had no layout rule, so the general column-label CSS placed a full-width checkbox above its caption; the test preview's three-word dictionary returned an empty successful result for real words such as 旅行.

The shared reader now keeps checkbox and caption in one touch-sized row, groups the Anki fields, makes disclosure controls consistent, places meanings before frequency/JLPT metadata, and presents readable part-of-speech labels. Dictionary failures retain an explanation and Retry, distinct from a successful lookup with no match.

For interactive testing, run `pnpm --filter @savi/web dev:reading` and open `http://127.0.0.1:5297/qa/reading.html`. This enables a local stdin/stdout worker using Savi's actual dictionary, tokenizer and review-card handlers. It has no database, provider credentials, listening socket or account write routes. Reading/account changes still use the isolated preview cache. The launcher builds the worker before accepting lookups. The first lookup initializes the dictionary and subsequent requests reuse it. AI generation remains unavailable. Ordinary test-mode fixtures stay deterministic; an unprovided sample now reports preview limitations instead of pretending the real dictionary has no entry.

Verification: the checkbox regression first failed on its horizontal position and then passed across all six viewports. Final 24 layout/retry/empty-state checks and 12 real-dictionary/worker-isolation checks passed. The real test resolves 旅行 (りょこう, travel/trip/journey), resolves inflected 思い through its dictionary form, checks a genuine missing entry, rejects account-write requests, and does not fabricate AI enrichment. UI/web type checks, the new Vite helper type check and Rust worker build passed. Live browser inspection verified the definition and inline checkbox at normal and390px widths, including a toggle and fixed footer/close controls.

Run the real dictionary browser checks with `SAVI_READING_DICTIONARY=1 pnpm --filter @savi/web exec playwright test reading-dictionary.spec.ts`. No production backend change is needed for this preview correction.
