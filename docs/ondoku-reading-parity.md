# Reading parity audit and delivery evidence

Status: research and implementation in progress; no full parity or rollout claim.
Baseline: Savi `63c144ec` (main, PR #57), checked 2026-09-13.
Reference: [Ondoku reader](https://ondoku-khaki.vercel.app), [owner repository](https://github.com/Gentle-mann/ondoku), local `codex/reading-mode` at `45565c0`. Remote main is `a7c4465`. Product identity is corroborated by Savi `docs/immersion-loop-design.md:54`. This is not ondoku3.com or ondoku.biz.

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
| R01 | Library cards, title/author, cover, All/Reading/Finished, progress and known percentage | UI + routes/library.tsx, BookCard.tsx | Pending |
| R02 | Audio import: MP3/M4A, drag/drop also OGG/WAV/FLAC | UI + AddBookModal.tsx | Pending |
| R03 | Pre-aligned JSON with sentence and word times, title/author, furigana | UI + bookLibrary.ts | Pending |
| R04 | PDF plus audio, PDF text extraction, local alignment server, background job | UI + AddBookModal.tsx/alignmentQueue.ts; server untested | Pending |
| R05 | Audio-only on-device transcription, Small/Medium/Large Turbo models, download cache | UI + whisper.worker.ts; model execution untested | Pending |
| R06 | Import phases/errors/retry; 20 MB transcription and 10 MB PDF limits | source | Pending |
| R07 | Built-in multi-chapter books, chapter transitions and chapter labels | UI + reader.tsx/builtinBooks.ts | Equivalent BYO library; proprietary media excluded |
| R08 | Sentence and word highlight, tap seek, auto-follow with manual scroll escape | UI + reader.tsx | Pending |
| R09 | Reading mode: full contrast, independent scroll, independent font size | source SettingsSheet.tsx + reader.tsx | Pending |
| R10 | Furigana toggle, four text sizes (16/18/20/24), warm night colors | source + UI settings | Pending |
| R11 | Play/pause/seek, speed 0.5/0.75/1/1.25/1.5, pitch preservation | UI + AudioBar/audioPlayer | Pending |
| R12 | Smart replay current/previous sentence, back 10s, half-speed once then restore | UI + AudioBar/reader | Pending |
| R13 | Intensive sentence pause, replay/continue, automatic chapter continuation | UI + source | Pending |
| R14 | Sleep 5/10/15/30/45/60 minutes, countdown, cancel, lifecycle expiry | UI + source | Pending |
| R15 | Background playback, lock-screen metadata, audio interruption handling | source audioPlayer; device behavior untested | Pending |
| R16 | Word lookup with surrounding sentence, native word/sentence clip | UI + DictionarySheet | Pending |
| R17 | JMdict readings, senses, POS, JLPT and frequency, pitch data | source dictService/dictTypes | Existing dictionary overlap; pending audit |
| R18 | Kanji meanings, on/kun, components, examples and community/user RTK stories | source DictionarySheet | Existing Savi card overlap; pending audit |
| R19 | Explicit sentence translation and AI fallback explanations, RTK story generation | source DictionarySheet | Preserve explicit Savi AI opt-in; pending |
| R20 | Word or sentence Anki cards, audio on back, deck choice, mining queue/retry | source miningQueue/MineWordPicker/DictionarySheet | Pending |
| R21 | Cloud sign-in, settings and progress sync, manual sync, last-synced status | source sync/SettingsSheet | Use existing Savi account; pending |
| R22 | Local audio persistence, missing-audio replacement on another device | source bookLibrary/reader | Pending |
| R23 | Delete imported book, resume position, alignment status | source library/bookLibrary | Pending |
| R24 | Touch long press/dictionary, responsive overlays, sentence seek affordance | source reader; narrow UI untested | Pending |

Not found in inspected reference: EPUB/DOCX import, generic TTS voice catalog, public document sharing, pronunciation scoring, comprehension quizzes, folders/tags, or arbitrary website import. These are not silently counted as reference features. No paid/account-only feature has been exercised. Browser source and owner source are distinguished from live functional verification.

## QA and rollout log

- Confirmed clean isolated worktree; branch `codex/ondoku-reading` pushed with same-name upstream.
- Inspected public library, add-book dialog, and reader controls; did not modify known-word state or submit reviews.
- Native-mobile task owns cloud `/v2/tokenize`, `/v2/dict/...`, `/v2/review/card`; interface coordination sent.
- Automated, rendered, audio, shared-account persistence, deployment and restart verification: pending.
