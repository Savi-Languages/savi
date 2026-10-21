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
- Installed normal desktop version 0.82.0 from `2e1f3d081741`; strict signature verification and `/v2/info` confirmed it. Existing Drive-backed 99.9 S01E08 loaded full source dialogue and generated English in the native reader. Native QA caught one upstream classification string accepted as text; structured response validation and a new cache version address it. Final install of this correction is pending.
- User changed live capture QA from Netflix to YouTube. MrFuji video `Wdu8Vh-UrIc` offered only Japanese (auto-generated) plus Auto-translate. The short capture finished with 23 saved lines, and no English companion was falsely labeled official. Capture state returned empty and playback was paused. This verifies fallback/exclusion on real YouTube; a real authored bilingual track remains unverified.
- No phone test (explicitly deferred), merge, or production deployment. Final correction checks and delivery closeout pending.
