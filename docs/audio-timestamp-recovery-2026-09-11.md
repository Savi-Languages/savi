# Slow-playback capture save failure — 2026-09-11

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](README.md#which-docs-to-use)

## Diagnosis

Antihero S01E01 failed while mixing saved WAV segments into `take.m4a`.
All 16 manifest segments were recorded at 0.75x. First-listen overlap
resolution retained eight contributing segments. The original graph reproduced
FFmpeg exit 234 and DTS overflow from INT64_MAX to a negative timestamp with
both the actual recording and a synthetic 48 kHz tone at a late episode offset.
A control at 1x without `atempo` succeeded. Resetting timestamps only before
`adelay` did not fix the failure.

The minimal fix generates timestamps from output sample count **after amix**,
using `asetpts=N/SR/TB`. The mix already contains the silence needed to place
recordings on the episode timeline; rebuilding its clock preserves placement.
Tempo correction remains 1/playbackRate and overlap selection is unchanged.
See the [FFmpeg setpts/asetpts documentation](https://ffmpeg.org/ffmpeg-filters.html#setpts_002c-asetpts).

## Error handling

Finish failures now produce a bounded, category-specific message for the native
alert and API response. Raw diagnostics remain in `finish-failed.txt` and the
daemon log. HTTP status codes retain their existing 400/404/500 semantics.
This avoids exposing tool output and filesystem paths in the dialog or browser
error toast. The retry instruction retains the existing reopen-and-record flow.

## Verification

- Regression test failed on the old code with the same FFmpeg exit 234.
- Generated audio: 0.5x, 0.75x, 1x, 1.25x, 1.5x, and 2x; late offsets,
  overlapping replay and separate later segment. Duration and audible placement
  are asserted, including initial silence.
- Error-message regression verifies bounded text and retention of diagnostics.
- Full daemon suite: 493 passed, 3 ignored. Feature Test release build passed.
- Both running recorder ports returned the new short error text and HTTP 400
  for an isolated missing-subtitle fixture. Fixture folders were moved to the
  ignored QA directory after the check.
- Feature Test UI: recovered episode shows 676 lines / 36:29 / three captures.
  Played and sought into the recovered section: playback advanced from 24:24
  to 24:27 with corresponding subtitle highlighting. Paused after QA and
  restored the original 1x review playback setting.
- CUA exposed the main window but did not display the separate native alert
  during the error test. The live API message and shared alert detail are
  verified; the native alert's final rendering was not visually confirmed.

## Recovery and local rollout

Recovered 771,162 ms of recorded media coverage and 220 subtitle lines into
an isolated library first. Appended the recovered take to the recorder library
and Feature Test library, retaining their existing takes. SHA-256 of the
recovered take matches the isolated validated output in both destinations.
The entire final Feature Test episode decodes without FFmpeg errors.

Original raw files are archived under the recorder library's
`.capture-recovered/netflix_81766262-20260911`. A second backup, the original
Feature Test episode/store, reproduction script, logs, and previous app bundle
are retained under ignored `.test-runtime/audio-timestamp-fix/`.

The updated Feature Test bundle is installed. The older recorder worktree
(`codex/audio-timestamp-fix`) contains the same narrow patch; its desktop
recorder was rebuilt and restarted with no active captures. The startup
`savi-dev` binary is also rebuilt so the LaunchAgent does not revert the fix.
