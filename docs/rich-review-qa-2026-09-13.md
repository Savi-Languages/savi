# Rich episode review and local library reconciliation

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

Episode review now shows rating controls directly for candidates and bookmarks.
The explicit `episode_again`/`episode_good` action admits and grades atomically;
reusing an action ID does not double-grade. Automatic selection keeps its budget.
`already_known` remains item-specific: it saves the item as a bookmark with that
feedback, stops scheduled practice and advances the current session. It does not
mark every word in the line known or hide the item from an all-items episode session.
Follow-up: exact-focus knowledge is now recorded; see knowledge-targets-qa-2026-09-13.md.

## Card details

`POST /v2/review/card` accepts `episodeId`, `lineText`, `term`, optional `context`
and `enrich`. It first reuses an exact matching Savi Anki note, requiring matching
sentence, word and episode media provenance. Otherwise it uses the same offline
dictionary, kanji, furigana and card renderer as Anki mining. No Anki note is written.

Quick dictionary content precedes optional strong AI enrichment. AI receives six
nearby subtitle lines on either side and a cached episode gist where available.
The learning profile uses the existing strong watch-review provider configuration
with bounded timeouts. Prompt and cache versioning prevent old explanations from
surviving the new grounding rules. Generated pitch is explicitly an AI suggestion,
not a verified accent dictionary entry.

Card display provides 12 independently selectable sections, stored on the device.
Anki markup is rendered through an inert tag whitelist; external media, scripts,
handlers and styles are not executed. At most two Savi media files are loaded,
with byte limits before JSON decoding. Pending card work is shared through a
bounded account-scoped memory cache. Private card content is not persisted in
browser storage. Missing screenshots are stated explicitly: hover records without
a captured screenshot cannot acquire one retroactively.

## Separate apps and recordings

Normal Savi and Feature Test had different library directories. Existing finished
recordings were backed up and reconciled locally; two distinct Antihero E1 takes
were merged through EpisodeStore, retaining original captures. Feature Test keeps
its own writable library and now reads normal Savi through `.library-sources.json`.

This JSON file contains an array of absolute existing library directories, at most
eight additional roots. Readers choose sidecar and audio from the same root, with
the primary complete pair taking precedence. Additional roots are not recursively
expanded. Capture managers, outboxes, credentials and take-store mutation remain
local. The normal running app was not restarted because it was recording E3.
The old normal binary does not dynamically read future Feature-only captures;
production and test cloud data also remain distinct.

Local audio resolution now precedes Drive lookup, so a working local episode is
not delayed by unavailable cloud media. Antihero E2 has 748 subtitle lines and
49m12s of captured audio; this take starts about ten minutes into source playback.
All 22 existing review items match exact source timestamps within that recording.
All 22 mapped clips contained audio in FFmpeg checks (peak -19.3 to -11.0 dBFS).

## Verification

- UI: 660 tests across 61 files passed; typecheck and desktop release build passed.
- Cloud: 14 watch-review tests and 24 AI routing tests passed.
- Daemon: 494 tests passed, 3 ignored; subsequent focused library-source,
  enrichment and card-renderer suites passed after final changes.
- Exact real Anki card lookup returned its rich HTML, screenshot and audio without
  modifying the nine-note Savi deck. Sanitizer and display preference tests passed.
- Installed Feature Test shows 11 episodes / 62 saved items, including E2's 22.
- Native E2 audio reached the visible Pause audio state at the matched 3:05 clip.
- Native Card display toggles revealed and hid kanji and example sections; default
  selections were restored afterward. Strong AI context completed successfully,
  preserved the scene's hypothetical claim and omitted uncertain pitch data.
- Normal capture remains active on E3; Feature Test capture state is empty.

Ignored `.test-runtime/rich-review/` holds local backups, audio-check evidence and
test/build logs. No actual learner rating was submitted during visual testing.
