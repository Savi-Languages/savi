# Episode review flow

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

The watching-review page now starts with one episode picker, grouped by show
and naturally ordered by episode. Each row shows its saved-item count. The
recording library contributes zero-item rows; saved review items remain
available even when recordings cannot be fetched. Archived items are excluded.
This lists recorded episodes and episodes with saved review items, not every
CSV-only historical watch that has no captured or saved learning material.

Selecting an episode starts an untimed session over all its non-archived saved
items in subtitle order, including future-due items, candidates, and bookmarks.
The queue is a snapshot: new synced items appear on the next session, removed
items are skipped safely, and the session never falls into another episode.
Successful ratings advance and update existing schedules. Candidates and bookmarks show the same rating controls; an explicit episode
rating admits and grades the item in one idempotent action. Automatic admissions
still have their own daily budget. Failed requests stay on the same item and reuse their action ID.
Skip changes only the current session. Back to episodes leaves saved ratings
intact. Preferences appear only beneath the picker.

## Verification

- Nine focused tests failed against the previous page, then passed with the
  episode flow: list/counts/order, future-due inclusion, session boundary,
  grade retry, admission, local skip, background sync, zero-item recordings,
  audio cancellation, and preference preservation.
- Full UI suite: 655 tests passed across 59 files. Typecheck and desktop release
  build passed. The final progress-bar/refresh refinements passed the focused
  suite and release build again.
- Installed Feature Test shows 10 episodes and 61 items at verification time.
- Visually opened Trillion Game S01E02 (1 item), revealed its subtitle and
  meaning, skipped locally, checked the completion summary, and returned to
  the episode list. No learning grade was written during manual testing.
- Opened Trillion Game S01E10 (12 items), advanced from item 1 to 2 via Skip,
  verified the hidden answer and continuing episode identity, and loaded the
  second item's episode audio at 1:51.
- The library currently reports a partial recordings warning; it does not
  block the episode list or review items. Sync now retries the library too.

Previous installed builds are retained under ignored
`.test-runtime/episode-review/`. Local skip state resets on leaving a session;
there is no persistent in-progress episode cursor in this change.
