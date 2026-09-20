# Read from your shows — implementation and verification

## Delivered behavior

Reading has a “Read from your shows” entry. It opens the existing daemon/Drive show catalog across languages, then naturally ordered episodes. Opening an episode derives a readable transcript from the original SRT, WebVTT or TTML track; absent or unsupported raw tracks use the available captured lines with an explicit label. This preserves original dialogue rather than generating prose.

Started readings appear directly in Continue reading with the current passage preview, including shows in another language. Position is checkpointed locally before navigating; network sync runs separately. Completion offers the next episode in that show/language, or “Next available” when numbering has a gap. Ordinary imported books retain their reader behavior.

Original audio uses the existing daemon/Drive transport. Captured cue index, original timestamp and text must agree before condensed timing is attached. Audio checksum and sidecar revision are verified again before playback. Local entries whose audio was pruned after sync retain the matching Drive twin as a fallback. Explicit offline audio downloads are keyed to the immutable reading snapshot. No duplicate audiobook upload, generated narration, or implicit learning event is involved.

## Architecture and safeguards

- `episodeReading.ts`: bounded subtitle parsing, immutable provenance, deterministic document IDs, episode ordering and revision deduplication.
- `episodeReadingLibrary.ts`: account-scoped catalog cache, on-demand creation, source verification, Drive fallback and offline audio.
- Existing Reading document/progress APIs and IndexedDB cache: optional source cue coordinates, episode provenance, started/last-read timestamps and list preview. Existing JSON columns handle the fields; there is no additional migration beyond the reader foundation's `0026_reading.sql`.
- The list capability `episode-reading-v1` protects against old servers that would silently strip unknown provenance. Unsupported servers leave the complete reading/progress local and display the pending-sync state. Cloud sync becomes available after the updated backend is released.
- Slow GET/create/update requests cannot overwrite a newer local checkpoint. Optimistic conflicts remain explicit.
- Revised transcript/audio snapshots remap the current passage only when text and original time agree. They do not reuse an unverified audio position or assume completion of changed content.

A linked transcript adapter was chosen over exporting/importing an EPUB for every episode: it reuses source identity, sparse timing, original audio and the existing reader without maintaining duplicate assets. The cost is that source availability and revision validation remain part of playback. ASS/SSA and TTML frame-based timing are not supported; the captured transcript fallback remains available.

## Branch and release boundary

`codex/read-from-shows` was created from `origin/main` (`0dcbed12a`). It includes the existing reader foundation from `codex/ondoku-reading` (`23ba07fb2` / draft PR #60), merged only into this isolated feature branch as `8122a7e3c`. Feature work is versioned 0.70.0. The installed app was newer than the main/reader foundation, so QA used a separate bundle instead of replacing `/Applications/Savi.app`.

This is implemented source, not a production release. No PR was opened, no PR was merged, and no production deployment or traffic change was made. Release must follow the user's PR merge and repository deployment workflow; review the included reader foundation as part of integration.

## Verification on 2026-09-20

- Typechecked shared UI, web and desktop hosts.
- The full shared UI suite passed 797 tests; the final focused run passed 26 tests, including two additional edge cases. Unit/regression coverage includes sparse/repeated captions, immutable IDs, numerical order and gaps, concurrent saves and slow opens, source checksum/timing changes, account isolation, offline snapshots, and pruned-local/Drive fallback.
- All 12 final show-reading browser checks passed. Browser checks use Chromium at desktop and 320 px, and WebKit at 390 px: show → episode → passage 25 → preview → reload/resume → finish → episode 2; old-server preservation without lossy uploads; explicit offline audio after the library becomes unavailable; preview across languages. Existing import, dictionary, bookmark, playback and resume flows also passed.
- Five cloud Reading API tests and an actual isolated PostgreSQL roundtrip passed. The latter applied the foundation migration twice, verified owner isolation, source/preview/timestamps, and optimistic concurrency. It used a throwaway loopback database, not production credentials.
- Read-only local parser check: 11 existing subtitle files, 2,796 cues. No transcript contents were copied into source control or modified.
- Built and ran the changed shared UI inside `Savi Show Reading QA.app`, bundle `dev.leoncao.savi.showreadingqa`, in the native Tauri shell on this Mac. Manually verified show/episode navigation, passage 25, a 40% resume card with passage text, direct resume, audio progression to 0:05/0:11 and pause, Finish episode, and opening episode 2. The QA library/audio were synthetic and all account writes were local fixtures. This does not claim signed-in production/Drive end-to-end or physical-phone verification.
- A read-only Claude CLI review highlighted concurrent-open and source identity/timing risks. Each was inspected independently; local-checkpoint protection, untagged episode identity and live show grouping were corrected and covered by checks. Its proposal to refuse text creation when audio cannot be verified was rejected: text remains usable with unavailable audio clearly shown.

Local logs live under the ignored `.test-runtime/mobile-review/`. `apps/web/qa/vite.reading.config.ts` is an explicit QA build entry; normal release builds do not include fixture account handlers. No connected physical phone was available; responsive browser coverage is not a native phone test. Live Drive authorization/playback should be checked after integrating into the user's current signed-in build.
