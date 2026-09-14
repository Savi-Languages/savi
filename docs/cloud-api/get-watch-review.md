# GET /v2/watch-review

All routes require the signed-in account. Sentence actions never mark words known or change Anki.


Returns `items`, `savePausedHovers`, and recent `aiDecisions`. Items include source identity, subtitle text/times, optional context, focus/meaning/reason, `state` (`bookmark`, `candidate`, `scheduled`), `learningKind` (`vocabulary`, `listening`), nullable FSRS `schedule` and `admittedAtMs`. Existing records without new fields default to scheduled vocabulary reviews. Only scheduled, non-dismissed items with `dueAtMs <= now` are due. The large future timestamp on new unscheduled items protects old clients; consumers must check state.
