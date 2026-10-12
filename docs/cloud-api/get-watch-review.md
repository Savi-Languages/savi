# GET /v2/watch-review

All routes require the signed-in account. Explicit vocabulary confirmations update Savi knowledge; sentence ratings do not infer mastery. No action changes Anki.


Returns `items`, `savePausedHovers`, and recent `aiDecisions`. Items include source identity, subtitle text/times, optional context, focus/meaning/reason, `state` (`bookmark`, `candidate`, `scheduled`), `learningKind` (`vocabulary`, `listening`), nullable FSRS `schedule` and `admittedAtMs`. Existing records without new fields default to scheduled vocabulary reviews. Only scheduled, non-dismissed items with `dueAtMs <= now` are due. The large future timestamp on new unscheduled items protects old clients; consumers must check state.

The response also includes `knowledgeRevision`, recent `backgroundAnalysis`, and full stored-job `contentProgress` grouped by episode/status. Counts do not include transcripts that have not synced. See [preparation](review-preparation.md).

## Conditional polling

Optional `previous` carries the last account/backend-scoped revision. If unchanged, items and aiDecisions are omitted; compact job progress and worker status remain. Clients retain their acknowledged item list. A knowledge or item/action/source change invalidates the revision.
