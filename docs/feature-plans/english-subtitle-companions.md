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
- Context consists of up to three original cues before and after within fifteen seconds, bounded to 6,000 characters. Missing context is labeled on cards. The old context-free translation cache is not reused.
- Read-only Opus 5.5 design critique was obtained with the authenticated Claude CLI. Verified recommendations adopted: sidecar retention, raw English timing, bounded translation, caption provenance, explicit cache versioning. Independent source audits caught provider track-ID URLs and optional metadata retention gaps, which were corrected and tested.

## Delivery evidence

Pending final exact-source build and runtime checks. No merge or production deployment is authorized by this feature implementation.
