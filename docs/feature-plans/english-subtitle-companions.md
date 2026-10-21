# English subtitle companions and reading

User scope: retain available platform English alongside Japanese on future captures; prefer it for Today sentence meaning; use surrounding dialogue for fallback translation; provide an English-only reading page per episode. Existing review modes, schedules, history, and Anki remain unchanged.

## Five-pass decision record

1. Existing captures retained one primary subtitle track. Today translated a complete sentence without neighboring dialogue. Most historical episodes have no authored English copy.
2. Success: platform English stays independently stored with verified source identity/timing; cards prefer aligned captions; every episode offers English reading without recording a review grade.
3. Additive path: optional capture payload and sidecar field, existing Drive artifact, English reader, existing chat endpoint with a complete-sentence/context prompt. No cloud migration or deployment.
4. Failure boundaries: exclude automatic translations/ASR/CC from authored-English selection; manual/app subtitle replacements cannot inherit platform provenance. Store the primary display offset separately. Reject stale episode/generation responses, partial replacements, source mismatches, and malformed/extreme timing. Retain a remote companion even if audio import is skipped. Labels distinguish platform subtitles and machine translation; translation failure never blocks grading.
5. Verification: focused Rust, extension, UI and Drive tests; desktop and WebKit layout fixtures; regular desktop install and actual Netflix extension check. Phone installation remains deferred under the user's earlier instruction.

## Tradeoffs and limits

- Embedding English and original source cues in the existing sidecar preserves upload/restore compatibility; a new Drive file kind would be dropped by older uploaders. New code preserves this field, but old client rebuilds cannot be retroactively fixed.
- Plain authored English is preferred to CC/SDH because the latter may transcribe an English dub. A missing plain track uses translation. English timing is matched conservatively; ambiguous speech falls back.
- Platform provenance currently travels with locally parsed platform files. Manual and external ASB-app round trips deliberately lack verified provenance and use translation rather than risk a false match.
- Existing episodes cannot acquire platform English while the platform page/track is unavailable. Their reader translates saved primary dialogue, twenty cues per page with two workers, caching by account, source language, target sentence, neighboring context, model profile and prompt version. Leaving cancels future queued work.
- Context consists of up to three original cues before and after within fifteen seconds, bounded to 6,000 characters. Missing context is labeled on cards. The old context-free translation cache is not reused. Prompt version 3 additionally requires a validated JSON translation envelope; malformed/classification output retries once with quality ordering and is never cached.
- Read-only Opus 5.5 design critique was obtained with the authenticated Claude CLI. Verified recommendations adopted: sidecar retention, raw English timing, bounded translation, caption provenance, explicit cache versioning. Independent source audits caught provider track-ID URLs and optional metadata retention gaps, which were corrected and tested.

## Delivery evidence

- UI: initial focused 47 tests and desktop typechecking passed. Drive: 69 tests passed; the final metadata-identity change passed the focused 51-test suite.
- Daemon: all 6 English-filtered tests passed, including restart retention and restored-sidecar adoption. The restored-sidecar fixture originally swapped episode and capture IDs; corrected to the production convention, with explicit identity assertions.
- Extension: 87 focused tests, 24 ownership tests, typechecking, and production build passed. The extra auto-translated URL regression passed (4 helper tests). Exact extension source `474975965d1f`, version 0.82.0, loaded and enabled in Edge.
- Browser fixtures: English reader official/fallback cases passed on desktop and WebKit; Today sentence-meaning/retry/cache passed on desktop and WebKit. Initial WebKit navigation timed out under heavy host load; the isolated retry passed in 31.7 seconds.
- Installed normal desktop version 0.82.0 from `2e1f3d081741`; strict signature verification and `/v2/info` confirmed it. Existing Drive-backed 99.9 S01E08 loaded full source dialogue and generated English in the native reader. Native QA caught one upstream classification string accepted as text; structured response validation and a new cache version address it. Final correction source `e83a305db9e8` was built, signed, installed at `/Applications/Savi.app`, and confirmed by `/v2/info` and the running process. Executable SHA256: `037292bc0d0597b02a9f985fb61a5fb3b3e50c14525db7dce15e934361d3ab5e`.
- User changed live capture QA from Netflix to YouTube. MrFuji video `Wdu8Vh-UrIc` offered only Japanese (auto-generated) plus Auto-translate. The short capture finished with 23 saved lines, and no English companion was falsely labeled official. Capture state returned empty and playback was paused. This verifies fallback/exclusion on real YouTube; a real authored bilingual track remains unverified.
- Correction checks: 29 focused UI tests passed, including classifier rejection and bounded retry. All 6 final reader/Today browser cases passed across desktop and WebKit. Desktop typechecking and production native build passed.
- Native MrFuji English reader opened a 42-page full saved transcript. Valid contextual translations rendered; failed upstream completions appeared as retryable errors rather than classifier text. Retrying preserved the already translated lines; all 20 first-page lines ultimately rendered. After quitting and relaunching the normal app (new process 27069), all 20 lines reappeared from the device cache with no translating/error placeholders. Reader remains open; compact player paused; `/v2/capture/state` empty.
- A second paused MrFuji upload (`2KhB3zo0lng`) only offered auto-generated English, confirming that an authored bilingual-track scenario cannot be established from these two uploads. No second capture was started. Both task-created Edge tabs were closed; regular extension remains enabled at 0.82.0.
- No phone test (explicitly deferred), merge, or production deployment. No temporary QA server remains. Exactly one checkout remains in each repository. Original app/extension and restoration instructions are preserved in `~/Library/Application Support/Savi App Backups/20261021-123931-english-companions/`.


## Transcript pagination overlap repair (2026-10-21)

The installed reader's compact player covered Previous/Next at the bottom of
the transcript. English was classified as full-bleed, making the persistent
player a fixed overlay. The original isolated reader fixture omitted that
composition. English now uses the existing stable AppShell hierarchy without
global navigation, reserving a separate row for the compact player and its safe
area. Audio stays mounted across route changes; no guessed footer padding.

The new real-App fixture reproduced the overlap before the change (pagination
bottom 860.4px versus player control top 843px). Afterward, all 9 English-reader
Playwright cases passed across desktop, iPhone WebKit and short landscape; the
regression checks bounds, hit targets, Next navigation/scroll reset, and reclaimed
space after player dismissal. Both App audio-identity tests and UI typecheck
passed. The feature-bug-rigor skill now requires actual-shell bottom-control
checks with a restored/paused mini-player, narrow and short layouts, and no
visibility-only substitutes. Native installation verification follows below.

Native closeout: normal desktop build passed; installed and code-signature
verified at `/Applications/Savi.app`, version 0.82.0, source `62fdddad373a`.
`/v2/info` and the running executable path confirmed the intended installed
build. Executable SHA256:
`c7347146e207220499eac2c0d6c9c41793ce40bfb906c2e66a32836cf8c44690`.
In the actual MrFuji reader, scrolled to the end with the existing paused player
visible, confirmed the full pagination above the player, clicked Next to page
2/42 and Previous back to cached page 1/42. Left that page's controls visible.
Capture state remained empty. Browser/phone viewport QA is not a physical phone
test; the previously deferred physical check remains deferred. No production
release or extension replacement was performed.

Recoverable app backup and restoration instructions:
`~/Library/Application Support/Savi App Backups/20261021-162219-transcript-pagination`.
App data, recordings, credentials and review history were preserved.
