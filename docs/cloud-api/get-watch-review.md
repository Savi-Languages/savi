# GET /v2/watch-review

`textTiming` is `timed` for legacy items. For `untimed` items, the two
zero timestamps mean the source has no time range. Show the text without
audio, listening exercises or a screenshot. A timed cue starting at zero
still has a positive end time and can be played.

`GET /v2/watch-review/{id}/screenshot` returns `{"dataUrl":null}` for
an untimed item, even if the same episode has a screenshot at 0:00.
For a timed item it returns the saved image as a data URL, or the same
null response when no image is available.

All routes require the signed-in account. Sentence actions never mark words known or change Anki.

Returns `items`, `savePausedHovers`, and recent `aiDecisions`. Items include source identity, subtitle text/times, optional context, focus/meaning/reason, `state` (`bookmark`, `candidate`, `scheduled`), `learningKind` (`vocabulary`, `listening`), nullable FSRS `schedule` and `admittedAtMs`. Existing records without new fields default to scheduled vocabulary reviews. Only scheduled, non-dismissed items with `dueAtMs <= now` are due. The large future timestamp on new unscheduled items protects old clients; consumers must check state.
