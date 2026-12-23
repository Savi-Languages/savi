# Watching review session walkthrough

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

Tested the installed Savi Feature Test desktop app with native accessibility actions and screenshots. Two real three-minute timers were allowed to expire. Six disposable copies of Trillion Game Episode 10 moments were used per run; only these copies received grades.

## Findings and fixes

- Longer revealed answers put rating controls below the window. Reduced card spacing and moved the explanation disclosure after the ratings. The answer and both controls now fit together at the tested approximately 1008 × 768 desktop window size.
- Grading left the page at inconsistent scroll positions. Timed practice now brings the practice panel into view and focuses each new card. Expanded secondary options reset for the next moment.
- The countdown showed no completed progress. Added a count of successfully saved grades and a final summary including the number marked Again.
- Expiry removed the answer being read. The timer now offers a stopping cue and preserves the current moment until it is graded or the learner explicitly finishes. The summary includes an untimed continuation action.
- Audio had no visible loading or playback state. Added loading, playback/pause, and completion states, with stale-event guards.

## Live verification

The first run saved five test grades and exposed the abrupt expiry. The second run saved six grades: four remembered and two Again. At 3:00, the sixth answer remained visible; grading it produced the correct summary: six reviewed, two to revisit soon. Audio loading, playing, pausing, answer reveal, both grades, explanatory disclosure, and per-card reset were exercised. No original learner grades or preferences were changed.

Both fixture batches and their action records were removed afterward. Database comparisons confirmed every original watch-review row remained unchanged.

Validation: full UI suite passed (652 tests), followed by all seven focused watching-review tests after adding audio-state coverage; UI typecheck and the desktop release bundle build passed. This verification covers the tested desktop window, not every viewport or audio device.
