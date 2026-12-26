# Immersion learning scope

Approved scope: Watch / Explore / Listen, selective review admission, adaptive sentence reviews, familiar audio, connected discovery, and optional speaking / intention search.

1. Success: quiet watching by default; save moments without creating debt; explicit, bounded admissions; one focused learning point; original audio before text for listening; useful recorded contexts for search and speaking. Never infer mastery from exposure or playback.
2. Implementation: additive watch-item state with legacy scheduled default; immutable UUID review actions folded over existing rows; atomic per-user admission limits; reuse core FSRS grade update. Extend the existing review view and shared audio sources. Roam explicit immersion mode through existing settings. Reuse recorded sidecars for context search, queue and scene practice.
3. Failure boundaries: preserve original rows and Anki history; scope actions/preferences to account; duplicate requests do not re-grade; unavailable AI stays pending; no fabricated audio, translations or catalog coverage; no transcript analytics. Ordinary hover alone never proves a listening problem. Restoring an archive must not reset its schedule. A short session stops without clearing outstanding work.
4. Verify: core and API tests for admission, adaptive grades, replay/dedup, restore and legacy migration; UI tests for due filters and source ranges; extension tests for mode defaults and capture behavior.

Schema/API changes: add `watch_review_actions` (append-only per-account UUIDs), add optional state/context/learning-kind/scheduler fields to response DTOs, and accept admission/archive/bookmark/listening actions on PUT /v2/watch-review/:id. Existing `again`, `good`, `dismiss`, `restore` remain accepted. Hover-selected items become candidates; explicit curated legacy items remain scheduled. Limits are settings, not changes to Anki or word-learning events.
