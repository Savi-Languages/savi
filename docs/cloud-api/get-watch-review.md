# GET /v2/watch-review

`textTiming` is `timed` for legacy items. For `untimed` items, the two
zero timestamps mean the source has no time range. Show the text without
audio, listening exercises or a screenshot. A timed cue starting at zero
still has a positive end time and can be played.

`GET /v2/watch-review/{id}/screenshot` returns `{"dataUrl":null}` for
an untimed item, even if the same episode has a screenshot at 0:00.
For a timed item it returns the saved image as a data URL, or the same
null response when no image is available.

All routes require the signed-in account. Explicit vocabulary confirmations update Savi knowledge; sentence ratings do not infer mastery. No action changes Anki.

Returns `items`, `savePausedHovers`, and recent `aiDecisions`. Items include source identity, subtitle text/times, optional context, focus/meaning/reason, `state` (`bookmark`, `candidate`, `scheduled`), `learningKind` (`vocabulary`, `listening`), nullable FSRS `schedule` and `admittedAtMs`. Existing records without new fields default to scheduled vocabulary reviews. Only scheduled, non-dismissed items with `dueAtMs <= now` are due. The large future timestamp on new unscheduled items protects old clients; consumers must check state.

The response also includes `knowledgeRevision`, recent `backgroundAnalysis`, and full stored-job `contentProgress` grouped by episode/status. Counts do not include transcripts that have not synced. See [preparation](review-preparation.md).

## Saved items

`GET /v2/watch-review?saved=true` returns only `{"items":[...]}` for the
signed-in account across languages. It ignores `previous` and excludes
retired sources. A saved item stays visible here even when its vocabulary
is already known.

An explicit `bookmarked` boolean determines whether an item is saved.
Older items can omit it. In that case, an item counts as saved when
it is not dismissed and either its `kind` is `bookmark` or its `state`
is `bookmark` or `scheduled`. Use the [bookmark actions](./put-watch-review-id.md)
to change the flag independently of the review schedule.

## Explicit Known decisions

`GET /v2/watch-review?known=true` returns `items` for the signed-in account
across languages, including unbookmarked vocabulary confirmations that
normal practice hides. It ignores `previous`. Combining it with `saved=true`
returns the intersection. Filter by the active language before displaying.

Each occurrence has its own ID. Send `undo_known` to that ID to correct it.
Other occurrences can still keep the same word marked known. This preserves
the bookmark and resumes any previous admission. A word without a previous
admission returns to candidate status.

A retired source can still have a blocking decision. In the Known list and
the corresponding undo response, an empty `episodeId` indicates that only
the decision remains available. Source, context and scheduling details are
withheld. Never turn this entry into a bookmark or a practice card.

## Conditional polling

Optional `previous` carries the last account/backend-scoped revision. If unchanged, items and aiDecisions are omitted; compact job progress and worker status remain. Clients retain their acknowledged item list. A knowledge or item/action/source change invalidates the revision.
