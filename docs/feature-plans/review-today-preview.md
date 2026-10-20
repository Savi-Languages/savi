# Additive Today review preview

User-approved scope: add shared cards and one Today queue alongside the existing
Flashcards, Review by episode, and immersion practice. Keep Anki separate and
preserve review history. Do not remove or replace the old review experiences.

## Implementation boundary

1. Existing behavior: vocabulary reviews are immutable word/sense/direction
   events sent through the offline outbox; episode items have independent
   schedules and idempotent actions. Both use the existing FSRS calculation.
2. Acceptance: Today is an additional menu entry; its shared card shows a focused
   prompt, revealed target answer, optional Savi details, and consistent grades.
   It combines priority vocabulary (including not-yet-due exploration) and due admitted episode items. Episode
   filtering changes selection only.
3. Minimal path: client adapters retain the original owner, IDs, sense, direction,
   and selection provenance. No schema migration, scheduler change, new endpoint,
   automatic admission, Anki request, or historical event rewrite.
4. Failure boundaries: fence asynchronous work by account/backend/language;
   deduplicate exact source identities only; keep unknown episode save outcomes
   on the same action ID and grade. Stop stale audio and hide listening/production
   answers. One failed source must not hide the available source.
5. Verification: pure queue tests; source-specific grade/retry/account tests;
   shared-card reveal/detail tests; narrow and desktop synthetic UI verification;
   exact-source desktop build and physical Android check when connected.

## Intentional first-slice limits

- Preserve each owner's scheduling and retry semantics. Do not merge memories
  across word and episode items without verified identity and migration work.
- Word grades use the existing durable outbox. Episode grades require server
  acknowledgement; do not imply that episode grading is available offline.
- No retroactive undo for acknowledged grades: the episode API cannot retract
  historical events. Skip/finish never records a grade.
- Savi details must not use the daemon's Anki card lookup. Rich details are
  optional, cannot redefine the graded sense, and cannot block grading.
- Existing entry points and their behavior remain intact for comparison.
- Comprehension uses one recall and separate sense grades. Matching targets
  across owners are deferred, not merged or graded twice. Again retains the
  vocabulary reviewer's spaced in-session retry.
- Library metadata reads in Today explicitly disable background preparation.
- Episode retry receipts include the original schedule; a newer schedule
  supersedes the retry. The learner can stop retrying explicitly without
  retracting any acknowledged history.

## Source and release

Start from `436436480ad33d660fc4af9cd9cbd115c8f50351`, verified as the installed
0.81.1 desktop source, in the single permanent checkout on
`codex/review-today-preview`. Preserve the preceding app bundle before local
installation. No production deployment or merge is part of this work.
This is an unreleased local preview on the installed version line; a release
version bump is deferred until a release is requested.

## Verification

- 103 focused tests across the Today adapters/cards/session and existing
  vocabulary session, outbox, episode readiness, and library boundaries.
- TypeScript checks passed for shared UI, web, and mobile. Web production build
  passed. Browser scenarios passed at 320px, desktop, and iPhone-sized WebKit:
  reveal/details, source-specific grades, lost-reply retries, missing listening
  audio, and no horizontal overflow. Synthetic accounts only.
- Actual `claude-opus-5-5` reviewed the implementation and verified the fixes.
  Confirmed issues addressed: ambiguous multi-sense prompts, answer priming
  across owners, outbox refresh ordering, durable episode retry recovery,
  changed-schedule confirmations, and grouped relearning repeats.
- Native audio was checked against the existing bridge's absolute timeline and
  `loadedmetadata`/`playing` events. Physical phone verification is deferred at
  the user's request, not substituted with a browser viewport.
- The episode preflight detects schedules already changed elsewhere. A
  simultaneous cross-device change between GET and PUT still needs a future
  server-side revision precondition; this preview does not change that API.
- The installed-app check exposed a slow-source loading barrier. Today now
  publishes each available source immediately; recording metadata can finish
  in the background. Starting a session freezes its items while other sources
  continue loading.
- Vocabulary requests use the selected batch size rather than prefetching 100;
  the existing endpoint may generate missing glosses sequentially, so excess
  prefetching can hit its request deadline.
