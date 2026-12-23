# Explicit knowledge, multiple targets, and moment screenshots

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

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

## Known target removal and RTK-only display

- Fixed episode practice including items whose feedback was `already_known`.
  The picker and remaining session now exclude those items and exact repeated
  focuses in the same language. Ordinary bookmarks remain reviewable.
- Knowledge writes remain on the existing server rating path. Read-only local
  verification found three `marked_known` events for 手に入れる; no extra knowledge
  events were created during QA.
- New card rendering emits only explicitly labelled community RTK stories.
  Review display also filters personal and unlabelled legacy stories from cached
  cards, without modifying the user's stored Anki notes.
- Regression verification: 17 focused UI tests, 10 daemon card tests, UI
  typecheck, diff whitespace checks, and desktop release build passed.
- Installed in Savi Feature Test. Native visual QA: Antihero E2 changed from 22
  to 17 reviewable items, starts with 手中にある, and shows only RTK stories for
  手 and 中. No review ratings were submitted during visual QA.

## Review sentence dictionary lookup

- Added hover, keyboard focus, and tap lookup on the revealed episode sentence.
  Uses the same `/v2/tokenize` and `/v2/dict` endpoints as the extension; no
  knowledge writes or AI requests are made by this interaction.
- Preserves the exact sentence, including gaps/punctuation; validates tokenizer
  reconstruction before replacing plain text. Resolves inflections through the
  supplied lemma and uses surface text for particles without a lemma.
- Definition panel includes readings, dictionary senses, Close/Escape, retry on
  failure, and a per-card cache. Stale requests cannot overwrite another word.
- 17 focused UI tests (four new lookup regressions), typecheck, diff check and
  desktop release build passed. Installed in Savi Feature Test.
- Native visual check: 手中 displays “in one's hands; in one's control”; switching
  to 検察側 displays “the prosecution; prosecution side” without advancing the
  session. Hover behavior is covered by the automated mouse-enter test; native
  visual verification used pointer clicks. No user learning ratings submitted.

## Editable review AI prompt

- Added a collapsible prompt editor directly above In-context explanation.
  Edits are per card, and explicit regeneration sends the complete edited
  user-message prompt verbatim through the existing authenticated learning AI
  endpoint. The JSON output contract remains visible/editable.
- Legacy cached/Anki explanations have no recorded prompt provenance. The
  editor honestly labels their prompt as prepared for regeneration. Successful
  explicit regeneration stores the exact sent prompt alongside the new card.
- Regenerated cards persist locally under a key containing the verified owner,
  episode, target and subtitle. No credentials enter the key or saved payload.
  Atomic writes keep the previous revision on failure. Reset prepares the default
  draft and does not call AI until Regenerate is clicked. No Anki notes are edited.
- Rejects blank/overlarge prompts, missing sign-in, truncated outputs and outputs
  without the contextual explanation fields. Existing card stays visible on error.
- Verification: 20 focused UI tests, 26 enrichment tests (including exact outgoing
  prompt wire verification), two prompt storage/bounds tests, UI typecheck.
- Desktop release build passed and was installed in Savi Feature Test. Native
  QA on 著しい (Antihero E2): opened the full prepared prompt, appended a request
  for concise plain English, regenerated successfully, and visually verified
  the changed contextual explanation plus success message. Left/reopened the
  episode/card and confirmed both the new explanation and exact edited prompt
  persisted. No learning ratings were submitted.

## Protected prompt structure and summary provenance

- Replaced full-prompt editing with Teaching preferences. Word/dictionary data,
  source dialogue, episode gist, output schema and evidence rules are read-only.
  Server rejects the legacy raw `prompt` write field; accepts bounded preferences
  and constructs the full message itself. Preferences are quoted before the fixed
  contract, and invalid AI output still leaves the previous card intact.
- Full prompt remains inspectable/copyable, with preview refresh, exact-sent vs
  prepared labels, and a note explaining episode-summary provenance. Empty
  preferences restore defaults. Legacy saved prompts remain readable unchanged.
- Verified quoted Antihero E2 gist matches the local cache
  `gist-learning-v2-206f712d5c00f4e9.txt`. Source resolver reads the recorded
  `.episodes/netflix_81766263/subtitles.srt`; 923 cues / about 14.6k text characters,
  below the 16k character sampling threshold. Summary is AI-generated context,
  not an official synopsis or externally verified plot report.
- Checks: four prompt-editor UI tests, three prompt-storage/contract tests,
  typecheck, and whitespace checks passed.

## Episode audio replay shortcut

- Plain S on an active episode review replays the current card's bounded audio
  from its start, including when already playing. The mouse button retains its
  play/pause behavior; an S hint and `aria-keyshortcuts` expose the shortcut.
- Ignores input/textarea/select/contenteditable controls, composition, held-key
  repeats, and Cmd/Ctrl/Alt combinations. No action outside a card session.
- Regression first failed without the handler, then all 15 WatchingReview tests
  passed, including replay-while-playing and editing/shortcut exclusions.
  Typecheck and whitespace checks passed.
- Desktop build/install succeeded. Restored 権威 in Antihero E2 and pressed S
  through native keyboard control: the audio button changed to Pause audio and
  the card displayed its episode timestamp 21:15. No learning ratings submitted.
