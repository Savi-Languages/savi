# Explicit knowledge, multiple targets, and moment screenshots

## Learner behavior

`I already know this` now writes an exact-focus `marked_known` learning action,
using the review intent's UUID. The existing bookmark/advance behavior remains.
The knowledge event updates the normal bucket projection and future AI evidence;
other words in the sentence are not promoted. A rating retry repairs a failed
knowledge write without duplicating an already stored action.

Migration 0025 copies previous explicit known clicks into learning_actions with
original IDs/timestamps and review-item provenance. The local test database
contained six clicks for five distinct targets; all six were recovered. The
migration does not infer knowledge from exposure, translate, or tokenize lines.

After Show answer, `Other words I don’t know` provides multi-select dictionary
lemma suggestions and an exact-phrase entry field. Up to eight targets can be
added per request. Each shares the original sentence/timing, receives a separate
schedule and enters the current episode session after the current card. New
items receive dictionary/AI card details; their essential definition is shown
even when optional expanded meanings are disabled. No redundant translation
request delays rating a newly selected learning target.

The owner-scoped `/v2/watch-review/{id}/targets` endpoint validates all quotes
before writing; deterministic item and learning-action IDs allow partial retries.
Existing target schedules are preserved. Selecting an unfamiliar target records
Flagged evidence, not a failed recall grade. No unknown targets were guessed or
saved into the user's records during native QA.

## Screenshots

The companion extension change captures a fully visible paused video region
when saving a hover/bookmark. It uses the existing screenshot permission/API,
limits the cropped JPEG to 240 KB and abandons optional image capture after two
seconds. Episode/account/time, player position and active-tab checks prevent
attaching a later or unrelated frame. Failure still allows text saving.

Screenshots are stored separately in owner-scoped watch_review_context, keyed
by language/episode/source timestamp. They are not part of list or AI prompts.
`GET /v2/watch-review/{id}/screenshot` requires ownership and shares the same
moment image across additional targets. The UI only renders bounded JPEG data.
This does not recover uncaptured historical frames.

## Verification and rollout

- Cloud watch-review: 17 tests pass, including known projection, account isolation,
  multiple targets, preserved schedules and owner-only shared screenshot access.
- Migration registry check passes; local migration verified six actions/five foci.
- UI: 663 tests / 62 files pass; typecheck passes.
- Native Feature Test: opened Antihero E2 item 21 (ありもしない), revealed answer,
  selected two additional words and saw Add 2; cleared selections without writing.
  Screenshot/AX inspection confirmed controls and layout.
- Companion extension: 12 focused tests pass; TypeScript compile and production
  build pass. Tests cover capture, scene changes, inactive tabs and tab-switch races.
- Claude read-only risk review timed out; source inspection and tests were used.

Feature Test and the local test backend were updated; normal Savi and production
cloud were not updated. The extension build is at
`asbplayer-immersion-learning/extension/.output/chrome-mv3`.
Browser security policy blocked access to Edge's extensions page and prohibited
alternate workarounds. Therefore extension reload and real Netflix screenshot
capture remain unverified; the built extension is not claimed to be active.

Local backups/logs are under `.test-runtime/knowledge-targets/`. Original captured
recordings and the ongoing normal daemon were not modified by this change.
