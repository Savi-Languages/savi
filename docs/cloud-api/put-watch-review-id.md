# PUT /v2/watch-review/{id}

The `listening` action requires a timed source. Untimed items return
HTTP 400 for this action and keep their existing review state.
All routes require the signed-in account. Explicit vocabulary confirmations update Savi knowledge; sentence grades do not infer word mastery. No action changes Anki.

Body: `{ "rating": "good", "actionId": "<client UUID>" }`. New clients must preserve the action ID across network retries. Legacy callers omitting it receive a server UUID for compatibility; retry idempotence then cannot be guaranteed.

## Bookmarks and grades

Grades can include `"history":{"direction":"reading","at":1735689600000}`.
Send the original attempt time in Unix milliseconds and reuse the same
payload for a queued retry. Send `listening` only for an audio target
heard before reveal, and `reading` or `production` for other prompts.
Omit history for unheard audio. The server uses the accepted grade,
authenticated item and original attempt time capped at receipt time to
write a [line check](../database/word_history_checks.md) in the same
transaction. Missing or mismatched channels add no check. This metadata
does not affect scheduling. Replayed action IDs add no new history.

For vocabulary, `admit` returns HTTP 409 with code `watch_already_known`
if this account marked the same focus known in the same language, even
at a different cue. Matching trims leading and trailing whitespace.
This applies to an already scheduled cue and retries of its admission.
The server preserves the schedule and records no new admission. Saving
the moment remains available. An explicit `undo_known` on the original
confirmation removes that constraint.

New scheduled and episode vocabulary grades also return HTTP 409 with
code `watch_already_known` while that mark is active. An offline grade
cannot clear the mark. Retrying a grade the server already accepted
returns the current item without changing its schedule or feedback.
Keep the original action ID for retries.

`save_bookmark` sets `bookmarked` to true. `remove_bookmark` sets it to
false, including for a retired source. Both preserve the schedule, due
time, feedback, admission state and dismissal flag. The older `bookmark`
and `candidate` actions change the review state. A new `listening` card
and a newly selected target each start with `bookmarked: false`.

Use `again`, `hard`, `good` or `easy` for a scheduled, active item. An
explicit episode grade (`episode_again`, `episode_hard`, `episode_good` or
`episode_easy`) schedules an unscheduled item and applies the matching
grade in one action. Discoveries still have a separate limit of ten new
admissions per UTC day. Restore a dismissed item before grading it.

`again` makes the item due in ten minutes. Other intervals depend on the
item's review history. `dismiss` and `restore` preserve that history.

`listening` records explicit learner-reported sound difficulty by creating a separate deterministic `:listening` candidate. It leaves the vocabulary item's schedule untouched. Retrying returns the existing listening projection. UI only offers this after dialogue reveal, and audio availability remains separate from text storage.

Admission defaults to 3 new reviews per UTC day, configurable with `saviDailyAdmissions` from 0 to 20. PostgreSQL uses a transaction-scoped per-user advisory lock; action UUIDs are unique within the account. Exhausted limits or conflicting UUID reuse return 409. A retry does not re-grade or reset due time. Short UI sessions never clear remaining due work.

Feedback actions `already_known`, `interesting`, and `too_hard` remain local to the learning point: the first two return it to a bookmark, while `too_hard` returns it to an unadmitted candidate. Original source and prior grades remain preserved in the action history.

`learn` explicitly schedules requested practice, clears feedback, and overrides
previous confirmation for the learning point without resetting its FSRS history.
It is independent of automatic daily admission limits. `undo_known` retracts the
current known confirmation and restores the previous admission category inferred
from its retained admission history. It returns the word to practice consideration;
it does not erase any action or rating. Known/Learn/Undo update vocabulary,
shared-word events and the knowledge revision in the same transaction. Action
IDs/timestamps are reused, so a late retry cannot become a new knowledge decision.


The historical `undo_known` action is labelled **Return to learning** in the UI.
It restores the saved review's prior scheduled/candidate state and preserves
its grade history, while recording explicit learning intent in Words. It is
not a neutral reversal of every older knowledge observation. Corrections
require an acknowledged server response; an offline error does not claim success
or queue an unseen Review correction. Generic Words actions retain their existing
durable offline queue.
