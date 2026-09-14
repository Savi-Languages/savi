# Reading parity audit and delivery evidence

Status: active parity work. The September 14 follow-up replaces transcript pagination and crowded controls with continuous reading and a focused study sheet. The approved production Reading backend rollout is live; authenticated Reading/dictionary checks pass. Native rendered reader/playback/theme checks also pass on iOS and Android. Full parity still depends on the explicit gaps and remaining acceptance items below. Differences and untested behavior are explicit.
Baseline: Savi `63c144ec` (main, PR #57), checked 2026-09-13.
Reference: [Ondoku reader](https://ondoku-khaki.vercel.app), [owner repository](https://github.com/Gentle-mann/ondoku), local `codex/reading-mode` at `45565c0`. Remote main is `a7c4465`. Product identity is corroborated by Savi `docs/immersion-loop-design.md:54`. This is not ondoku3.com or ondoku.biz.

## September 14 deeper audit: offline study and Anki audio

Rechecked the live owner app's library, add-book dialog, reader, settings, mining picker and dictionary. Traced `routes/library.tsx`, `reader.tsx`, `AddBookModal.tsx`, `SettingsSheet.tsx`, `MineWordPicker.tsx`, `DictionarySheet.tsx`, `dictService.ts`, `dict.worker.ts`, `bookLibrary.ts` and `readerStore.ts` in the owner checkout at `45565c0`. Remote main was independently checked at `a7c4465a20432b82f5ec0c2daba5dca27eefff32`; local reading-mode source and deployed behavior are separate evidence. Reference source: [owner repository](https://github.com/Gentle-mann/ondoku), [dictionary worker](https://github.com/Gentle-mann/ondoku/blob/a7c4465a20432b82f5ec0c2daba5dca27eefff32/src/workers/dict.worker.ts), [library](https://github.com/Gentle-mann/ondoku/blob/a7c4465a20432b82f5ec0c2daba5dca27eefff32/src/routes/library.tsx). No reference books, recordings, private stories, API keys or account data were copied.

| Finding | Evidence and decision | Savi result |
|---|---|---|
| Saved sentence translations | `DictionarySheet.tsx` caches by sentence. Savi previously kept a translation only while the sheet stayed open. | Implemented account/source-language/target-language/text keyed device cache, automatic restore, Hide/Show and explicit Update translation. A failed update preserves the saved translation. No automatic paid requests. |
| Offline dictionary | `dict.worker.ts` downloads a whole SQLite lexicon into IndexedDB. | Implemented persistent saved definitions and explicit refresh. Successful lookups remain available after reopening or losing service; errors and empty entries are never cached as dictionary misses. This is **saved-lookup coverage**, not the whole lexicon. |
| Word audio on word cards | `MineWordPicker.tsx` and `DictionarySheet.tsx` choose word timing for word cards and sentence timing for sentence cards. Savi previously attached the full sentence for both. | Implemented original word WAV extraction when valid alignment exists; sentence cards retain sentence audio. Untimed words explicitly use and label sentence audio. Invalid/reversed/out-of-sentence word ranges cannot be clipped. |
| Native Anki deck files | Reference uses AnkiConnect; Savi's separate native task completed a portable host integration. | Integrated `18b66a68` as `02bc8d2b`: shared Reader uses native deck-file export where supported, retains the desktop durable queue, and reports file preparation separately from import. Native task separately verified iOS export and Android AnkiDroid import. |
| Whole-library known percentage | Live badge shows 94%; source fixes the bundled book to 94 and new imports to 0. | Corrected earlier interpretation: not a verified dynamic coverage feature to reproduce. Savi retains evidence-based passage coverage. |
| Multiple imported audio chapters | Built-in reader handles episode file changes, but `AddBookModal` and `BookMeta` accept one audio file per imported book. | Existing continuous audiobook chapter navigation remains. Multiple independent audio files in one imported book are not claimed as either app's verified import feature. |
| Longest lexical match | Worker checks up to eight code-point prefixes in one local SQL query. | Savi already uses its morphological analyzer and merges aligned word spans; automatic prefix matching across separate tokens is still a distinct gap. Avoid issuing eight network dictionary requests on every tap. |
| Per-kanji personal RTK stories | Live dictionary shows separately labelled personal Anki and community stories; source can generate/cache one story per character. | Savi's existing rich-card generation and community kanji details are different. Personal per-kanji story import/selection remains a gap; no reference user's stories copied into Savi. |
| Direct Mine picker | Live Mine opens a sentence character picker; source chooses a word and queues a card. | Savi's Study action opens the current sentence with tappable words, with an explicit export choice. Existing saved-word/review actions are retained. No reference Anki note was created during this audit. |

Implementation decision and risk review:

1. Current behavior: dictionary results and translations disappeared on sheet remount; all Anki audio used sentence boundaries.
2. Success: saved study aids survive reload and service failure; word exports contain the actual selected time range; no changes to learning history.
3. Path: use the existing account-scoped IndexedDB cache and Anki host seam. Bound dictionary entries to 200 and translations to 100, each collection to one million serialized code units. A single oversized entry remains available for the current session. No API/schema changes or backend rollout.
4. Failure cases: account changes before/after asynchronous storage, unavailable storage, empty dictionary results, failed refresh, invalid word timing and missing audio. Storage failure leaves online results usable but does not claim they were saved. Existing keys remain server-side. Full-lexicon bundling is a separate distribution/download design, not a hidden dependency of this change.
5. Verification: cache/audio unit tests started failing before implementation. Browser coverage checks persistence, outage refresh, labelled audio choice and actual WAV bytes; native host tests preserve desktop queue and account checks. Reverting the shared UI/cache milestone restores earlier behavior without a migration; cached study aids do not alter cloud state.

Acceptance for this increment:

- 13 focused unit tests passed across study cache, clip selection, native export helper, desktop queue and token handling.
- 36 browser checks passed across six viewport/engine combinations for saved study data, audio controls and dictionary error/retry regressions. A further 18 checks, including the new actual-WAV assertion, passed: exported word audio is 32,044 bytes, mono PCM at 16 kHz, exactly one second instead of the fixture sentence's three seconds.
- Real Episode 193 `旅行` definition and explicit sentence-audio fallback visually checked; phone-sized 390px saved translation/dictionary layout inspected. The translation fixture is isolated; this does not claim a live provider call for the private episode.
- Shared UI and web TypeScript checks passed for this milestone. Six final iPhone WebKit/desktop checks passed after review wording and defensive translation resets. A read-only Claude critique raised two remount-related concerns; inspection of the keyed dictionary lifecycle and a follow-up review ruled them out. The actionable cached-refresh wording concern was fixed; no blocking findings remained. Mobile host rebuild/retest with the new word-range/cache logic remains the native task's integration step. No frontend deployment or merge to main in this increment.

## September 14 follow-up: immersive reading

1. Evidence: side-by-side browser inspection of Ondoku and Savi showed oversized transcript chrome, permanent per-line controls, interrupted reading every 24 passages, and repeated dictionary/AI content. A live episode check also exposed the intensive boundary selecting the next sentence.
2. Acceptance: read past the old page boundary without a navigation click; retain the visible passage on reopen; keep the sentence just heard active for replay/study; make the word meaning and primary study actions accessible on narrow and landscape screens.
3. Implementation: extend the nearby passage window while scrolling, retain an earlier-text action for distant jumps, cache tokenization in memoized passage components, use one passage handle, and separate the dictionary's scrollable content from its fixed actions. No cloud contract, database, or native host changes.
4. Risks: append/prepend scroll movement, stale jump targets, intensive boundary equality, partial imported token coverage, and short landscape viewports. Rendering a whole 50,000-passage document at once was rejected; opening/jumping loads nearby text and memoization limits audio-tick rendering to the active passage.
5. Verification: failing regressions first for continuous flow, per-line clutter, adjacent sentence boundaries, and missing lookup in partially timed text; then multi-viewport browser checks and the real local episode's decoded audio. Native integration and production authentication remain separate verification steps. Revert this frontend milestone to restore the preceding reader without migrating data.

The dictionary now places meanings before utility actions, keeps Save/Learn/Mark known reachable, and expands kanji/AI detail on request. Original text, word timings, furigana, bookmarks, review actions, and Anki export remain available. These interface changes alone did not resolve the production404; the separately approved backend deployment now resolves it (see [rollout evidence](reading-cloud-rollout.md)).

## Implementation plan and constraints

1. Inventory current reader UI and source, including local reading-mode improvements.
2. Add account-owned reading documents and progress in the existing cloud Postgres database; authenticated `/v2/reading` routes, one migration, in-memory equivalent for isolated tests. Documents use client UUIDs and immutable content; mutable progress uses optimistic version checks. No second personal account or database.
3. Add shared React reading library and reader; original Savi presentation. Reuse current knowledge, saved targets, scheduler, explicit AI generation, dictionary and audio infrastructure. Keep daemon-only tools capability gated on phones. Mobile task owns cloud dictionary/card endpoints.
4. Add bounded import parsing, original file playback, precise timing when supplied, honest untimed fallback. Preserve existing audio sync opt-in. Local offline cache is scoped to account and origin; pending state remains visible on failures.
5. Exercise synthetic fixtures, malformed/large documents, account isolation, stale writes, keyboard/touch and narrow UI, audio timing, offline persistence; then review, PR and authorized local rollout. Never write synthetic learning evidence to the real account.

Alternative rejected: embedding Ondoku and its Supabase account would fork learning history and duplicate SRS. Reusing only the current episode player is insufficient because independent reading position, text-only documents, and word timing are separate concerns.

## Feature inventory and parity matrix

Evidence states: UI = observed in public app; source = inspected owner source; untested = behavior not exercised. Implementation/test columns remain explicit until verified.

| ID | Reference feature | Evidence | Savi implementation / tests |
|---|---|---|---|
| R01 | Library cards, title/author, cover, All/Reading/Finished, progress and known percentage | UI + routes/library.tsx, BookCard.tsx | Library, title/author, original cover design, filters and progress implemented; rendered QA. Knowledge percentage reflects analyzed passages in the reader. Reference whole-library badges are static defaults, not verified dynamic coverage. |
| R02 | Audio import: MP3/M4A, drag/drop also OGG/WAV/FLAC | UI + AddBookModal.tsx | File picker and drop import; original audio cached as bytes (WebKit-compatible); WAV playback exercised. |
| R03 | Pre-aligned JSON with sentence and word times, title/author, furigana | UI + bookLibrary.ts | Validated sentence/word milliseconds and reference seconds parser; exact text/ruby; 8 parser tests. |
| R04 | PDF plus audio, PDF text extraction, local alignment server, background job | UI + AddBookModal.tsx/alignmentQueue.ts; server untested | PDF.js worker extraction passes browser test. Optional stable-ts daemon jobs; real Japanese 3-passage alignment smoke passed. |
| R05 | Audio-only on-device transcription, Small/Medium/Large Turbo models, download cache | UI + whisper.worker.ts; model execution untested | Browser WASM ASR worker with Tiny/Small/Medium/Large Turbo and model caching implemented; real Japanese Tiny-model browser inference passed in 8.9s. Larger models are wired but not downloaded in QA. |
| R06 | Import phases/errors/retry; 20 MB transcription and 10 MB PDF limits | source | Saved account-scoped import drafts, pause/resume/errors and size limits implemented; focused unit tests. |
| R07 | Built-in multi-chapter books, chapter transitions and chapter labels | UI + reader.tsx/builtinBooks.ts | Ordered chapter metadata, contents navigation and continuous audiobook transitions; original three-chapter Savi story. Separate chapter audio files should be imported as individual books. Reference book media excluded. |
| R08 | Sentence and word highlight, tap seek, auto-follow with manual scroll escape | UI + reader.tsx | Timed sentence/word highlighting, explicit passage seek, follow/manual-scroll escape; playback and rendered QA. |
| R09 | Reading mode: full contrast, independent scroll, independent font size | source SettingsSheet.tsx + reader.tsx | Separate read/listen position and size; read resume across reload verified. |
| R10 | Furigana toggle, four text sizes (16/18/20/24), warm night colors | source + UI settings | Furigana, 16/18/20/24px, warm-night preferences implemented; rendered/night persistence QA. |
| R11 | Play/pause/seek, speed 0.5/0.75/1/1.25/1.5, pitch preservation | UI + AudioBar/audioPlayer | Original audio player + pitch preservation, 0.5–2x, seek; browser audio and 5 player tests. |
| R12 | Smart replay current/previous sentence, back 10s, half-speed once then restore | UI + AudioBar/reader | Current/previous replay, -10s and half-speed once with restoration; player tests. |
| R13 | Intensive sentence pause, replay/continue, automatic chapter continuation | UI + source | Intensive exact boundary pause and next sentence; Chromium/WebKit QA; continuous audiobook chapter continuation uses the same player. |
| R14 | Sleep 5/10/15/30/45/60 minutes, countdown, cancel, lifecycle expiry | UI + source | Sleep choices/countdown/cancel and absolute expiry; unit tests. Native deadline hook integrated; native combined verification pending. |
| R15 | Background playback, lock-screen metadata, audio interruption handling | source audioPlayer; device behavior untested | Browser MediaSession and native PlaybackElement; native task owns background/device acceptance, combined rollout pending. |
| R16 | Word lookup with surrounding sentence, native word/sentence clip | UI + DictionarySheet | Dictionary in context and exact aligned word/sentence clips implemented; dictionary/translation rendered QA. |
| R17 | JMdict readings, senses, POS, JLPT and frequency, pitch data | source dictService/dictTypes | JMdict readings/POS; genuine newspaper frequency bands and unofficial kanji JLPT levels with attribution. Existing labeled pitch sources retained. |
| R18 | Kanji meanings, on/kun, components, examples and community/user RTK stories | source DictionarySheet | Shared kanji readings/components/meanings, dictionary examples and community stories; explicit generated personal details persist through existing Savi cards. |
| R19 | Explicit sentence translation and AI fallback explanations, RTK story generation | source DictionarySheet | Existing explicit translation and Generate controls reused; translation QA; no automatic paid inference. |
| R20 | Word or sentence Anki cards, audio on back, deck choice, mining queue/retry | source miningQueue/MineWordPicker/DictionarySheet | Word/sentence/deck/original-WAV Anki export; durable retry queue, stable owner tags, bounded inert card HTML. Fake AnkiConnect route test verifies audio on the back and uncertain-response reconciliation with one added note. |
| R21 | Cloud sign-in, settings and progress sync, manual sync, last-synced status | source sync/SettingsSheet | Same Savi owner/database, offline cache, CAS progress, manual sync, pending/error state; 6 repository + 4 cloud tests, including same-account Anki evidence and zero manufactured learning events. |
| R22 | Local audio persistence, missing-audio replacement on another device | source bookLibrary/reader | IndexedDB bytes (including WebKit), explicit missing/replacement audio, opt-in Drive with content-digest reconciliation implemented. |
| R23 | Delete imported book, resume position, alignment status | source library/bookLibrary | Reversible archive/restore, independent resume, saved alignment job status. Permanent deletion not implemented. |
| R24 | Touch long press/dictionary, responsive overlays, sentence seek affordance | source reader; narrow UI untested | Responsive native dialogs and touch word lookup; six viewport playback/resume checks passed across runs. Word long-press seek, movement cancellation and tap lookup implemented; all 18 reader checks pass across six viewports. |

Not found in inspected reference: EPUB/DOCX import, generic TTS voice catalog, public document sharing, pronunciation scoring, comprehension quizzes, folders/tags, or arbitrary website import. These are not silently counted as reference features. No paid/account-only feature has been exercised. Browser source and owner source are distinguished from live functional verification.

## QA and rollout log

- Confirmed clean isolated worktree; branch `codex/ondoku-reading` pushed with same-name upstream.
- Inspected public library, add-book dialog, and reader controls; did not modify known-word state or submit reviews.
- Native-mobile task owns cloud `/v2/tokenize`, `/v2/dict/...`, `/v2/review/card`; interface coordination sent.
- Unit and synthetic account route tests plus real browser audio/PDF checks completed as itemized above. The backend deployed after explicit approval, with authenticated route checks before traffic switching. Normal Android import and playback saved4,960ms to production, and the normal iOS app synced and reopened the real episode text. Audio correctly stayed local until opt-in sync or attachment.
- Local alignment runtime installed under the existing library `.reading-tools`; no recording processes restarted. Active Netflix capture preserved.
- Native task owns the next global version bump and combined rollout. Spotify 0.60.0 and PR58 integration are required before final acceptance.

### Local processing extension

The remaining reference workflows require explicit local work: PDF acoustic alignment and original-audio Anki export. Plan adds authenticated daemon `/v2/reading/tools`, `/v2/reading/align`, `/v2/reading/align/{id}`, and `/v2/reading/anki`. Alignment uses an optional, isolated stable-ts Python runtime under `.reading-tools` in the existing library, with retained job files and machine-generated timing clearly identified. It never starts or replaces capture daemons. Anki exports accept only bounded text and PCM WAV clips, build inert card HTML in Rust, and use stable owner/card tags for uncertain-retry reconciliation. These are content/export operations, not fabricated exposure or rating events.

### Final verification and review (2026-09-13)

- Reading-focused unit tests: 26 passed. Shared UI full-suite run recorded separately in the PR.
- Reading cloud routes: 4 passed, including immutable/idempotent content, CAS conflicts, owner isolation, chapter validation, text-preserving Anki evidence and no learning-event writes. PostgreSQL build check passed.
- Local daemon: 4 passed, including verified-owner isolation, bounded inputs and fake-Anki uncertain-response recovery. No real Anki notes or Savi learning events were generated by tests.
- Real browser tests: 18 reader cases across 320px Chromium, iPhone WebKit, Android Chromium, landscape, tablet WebKit and desktop; plus PDF.js extraction on all six. Acoustic Whisper Tiny browser test passed on original Japanese synthetic speech. Local stable-ts matched all three fixture passages.
- Desktop and phone reader/dictionary layouts visually inspected. Fixed a scoped CSS rule that obscured the existing Generate AI button.
- Read-only Claude review completed. Independently verified/fixed batch retry starvation, import progress clobbering, cross-repository/tab mutation races, Anki deck identity, 5xx cache fallback and synchronous alignment file work. Router body-limit concerns were already covered by explicit 16/96 MiB limits; projection reads are cached. Reference pitch table has **zero rows** in the inspected bundled SQLite database.
- Storage errors remain explicit; the user must retain source files and free device space if browser storage is full. Original audio is cached locally unless Drive sync is enabled. Large model/browser memory and native codec support remain device-dependent. Alignment jobs intentionally retain their private source/result files for recovery; retry uses a new job UUID.
- Native task owns combined version 0.61.0, app artifacts and safe rollout. Active Netflix capture must finish safely before replacing normal Savi.app or restarting its daemon. No main-branch merge was performed here.
