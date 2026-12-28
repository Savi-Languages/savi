# Immersion learning scope

Watching should be quiet by default. Saving a moment should not create
a review obligation. Admission is explicit and bounded per account. Each
review focuses on one learning point. Play original audio before showing
text in listening practice. Use recorded sidecars for context search,
queueing and optional speaking practice. Keep immersion preferences in
account settings.

## Compatibility

- Preserve [older review items](../cloud-api/get-watch-review.md) as scheduled.
  A hover can create a candidate. It cannot establish mastery or a listening
  problem. Preserve Anki history and the original review schedule on restore.
- Retry [review actions](../cloud-api/put-watch-review-id.md) with the same
  client UUID. Fold [actions](../database/watch-review-actions.md) into the
  existing state and reuse core FSRS grading. Test concurrent admissions,
  duplicate submissions and legacy callers alongside adaptive grading.
- Keep unfinished work after short sessions. When AI is unavailable,
  leave requests pending. Never fabricate recordings, translations or
  catalog coverage. Keep transcripts out of analytics.
- Verify due filters and audio ranges in the UI. Check mode defaults and
  capture in the extension.
