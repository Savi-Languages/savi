# PUT /v2/watch-review/{id}

The `listening` action requires a timed source. Untimed items return
HTTP 400 for this action and keep their existing review state.

All routes require the signed-in account. Sentence actions never mark words known or change Anki.

Body: `{ "rating": "good", "actionId": "<client UUID>" }`. New clients must preserve the action ID across network retries. Legacy callers omitting it receive a server UUID for compatibility; retry idempotence then cannot be guaranteed.

Actions: `admit`, `bookmark`, `candidate`, `again`, `hard`, `good`, `easy`, `dismiss`, `restore`, `listening`. Ratings require an admitted, non-archived item. FSRS-4.5 uses Savi core's existing explicit-grade calculation with a separate sentence memory state. Again is due after 10 minutes; other intervals adapt. Archive/restore preserves schedule and state. No grade can be inferred from listening.

`listening` records explicit learner-reported sound difficulty by creating a separate deterministic `:listening` candidate. It leaves the vocabulary item's schedule untouched. Retrying returns the existing listening projection. UI only offers this after dialogue reveal, and audio availability remains separate from text storage.

Admission defaults to 3 new reviews per UTC day, configurable with `saviDailyAdmissions` from 0 to 20. At 20 currently due moments, new admission pauses. PostgreSQL uses a transaction-scoped per-user advisory lock; action UUIDs are unique within the account. Exhausted limits or conflicting UUID reuse return 409. A retry does not re-grade or reset due time. Short UI sessions never clear remaining due work.

Feedback actions `already_known`, `interesting`, and `too_hard` remain local to the learning point: the first two return it to a bookmark, while `too_hard` returns it to an unadmitted candidate. Original source and prior grades remain preserved in the action history.
