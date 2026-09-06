# Review from watching

Review → From your watching holds curated learn/refresh expressions and whole-line interests. This is a separate sentence collection, not a vocabulary-knowledge projection. A hovered sentence does not mark any word unknown. No Anki export occurs.

## Behavior

The signed-in user's `saviSavePausedHovers` setting defaults false. With the updated browser extension and the preference enabled, an exact primary subtitle cue hovered continuously for 1.5 seconds while paused is saved. Leaving, playing, seeking, changing episode or changing account cancels the dwell. A notification overlay or translated second track does not qualify.

Saves carry language, episode ID, original source cue times and sentence text. The extension uses a durable account-and-backend-bound outbox, tries immediately, then every minute and on background startup. A cached explicit opt-in permits offline queuing for at most 24 hours. The server rechecks consent; disabling collection drops that account/backend's pending hover saves on the next successful drain. Existing saved items stay available.

The desktop review initially hides the sentence/meaning for recall. Replay maps the original source timestamp to its exact sidecar cue in condensed audio. Missing local audio leaves text review available. Curated explanations are stored; hover lines can request a labelled machine translation on reveal. The user can dismiss and restore accidental saves.

Again schedules 10 minutes; Got it schedules 3 days. These are simple revisit intervals, not FSRS or proficiency grades. Ratings require connectivity and report failure without advancing. Due counts refresh while the page is open.

## API and persistence

- `GET /v2/watch-review`: `{items, savePausedHovers}` for authenticated user.
- `POST /v2/watch-review`: bounded text, language, stable episode ID, source start/end milliseconds, focus/meaning/reason, kind `learn|refresh|hover`; hover requires `dwellMs >= 1500` and opt-in.
- `PUT /v2/watch-review/{id}`: `{rating: again|good|dismiss|restore}`; another user's item is 404.

Migration 0022 stores a version-independent JSON payload plus mutable due/dismissed columns in PostgreSQL. Identity is SHA-256 of `[language, episodeId, sourceStartMs, trimmedFocus]`. Duplicate writes preserve prior explanation, rating and dismissal. The in-memory test store follows the same contract.

## Validation and current scope

Cloud tests cover auth, ownership, duplicate writes, interval preservation, opt-in, invalid cues, dismissal and restoration. UI tests cover source-to-condensed mapping and language/due filtering. Extension tests cover dwell, playback cancellation, exact primary cue matching, opt-out and offline backend/account isolation. The user's initial local feature-test batch contains 8 learn and 6 refresh expressions from the recorded Trillion Game episode.

This feature is installed in the local Feature Test app/backend and built extension, not deployed to production. Reload the extension and Netflix after a browser build. It does not reconstruct historical whole-line hovers, generate a new curated batch automatically at recording completion, or guarantee local audio for a line saved without recording. The `savi-watch-review` skill performs future contextual recommendation sessions on request.
