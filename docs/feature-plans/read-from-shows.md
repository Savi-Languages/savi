# Read from your shows — implementation and verification

> **Feature history.** Use this for the original intent. Check today’s callers and tests before applying any steps or assumptions. [Docs guide](../README.md#which-docs-to-use)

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


## Normal-app integration on 2026-09-20

The user explicitly requested installation into the normal signed-in laptop app and connected physical phone. `codex/read-from-shows-devices` was created from `origin/main`, integrated the installed 0.74 native/sleep-timer foundation (`d7297d561`) into that feature branch, and cherry-picked the show-reading feature. Version 0.75.1 source is `ab6b8fe6e`. The newer native features are retained; no production release, PR, merge into main, or backend deployment was performed.

- Normal `/Applications/Savi.app` was updated to 0.75.1. The previous 0.74 bundle is preserved under `Projects/savi-rollout-backups/20260920-show-reading/`; app data and sign-in were retained.
- The actual laptop library showed 19 shows in Re-listen and in Reading. Hands-on Tauri checks opened Trillion Game S01E02 (837 original subtitle passages), scrolled the transcript, played real original audio, returned to its passage preview, resumed directly, finished the episode and opened S01E03. The test completion was undone afterward. Existing reading previews survived the app update. The final 0.75.1 app was then tested against the same real episode: paused at 15.4 seconds, returned to Reading, reopened its preview, and verified the exact 15.4-second audio position was restored. Playback was left paused and the app returned to Reading.
- Hands-on testing found that slow metadata loading could overwrite a saved audio timestamp with zero. Playback checkpointing now starts only after the stored seek is restored. A delayed HTTP/range-audio regression reproduced the failure before the fix and passed afterward on desktop Chromium, small-phone Chromium and iPhone WebKit.
- Native integration includes saved/downloaded recordings even when Drive is disabled; their persisted audio revision must pass native checksum verification before use. Regression tests cover this. Reader title and passage timing are supplied to native media controls.
- Typechecks passed for shared UI, web, desktop and mobile. The full combined shared UI suite passed 861 tests, and mobile passed 80 tests; two newly added saved-mobile regressions subsequently passed in a focused 16-test run. Twelve show-reading browser flows, three delayed-audio regressions and nine existing reader flows passed. Desktop release and normal Android debug builds succeeded at 0.75.1; all version fields agree.
- The physical Pixel 8 was connected and authorized. `adb install -r` successfully updated normal package `com.savilanguages.mobile` to the first 0.75.0 build without clearing data. Its screen was locked; before hands-on verification and the final 0.75.1 installation, it disconnected and `adb devices` became empty. Reconnect and unlock are required. The final APK is `artifacts/mobile/app/Savi-app-debug.apk`. Do not treat the physical-phone Reading flow or native audio as verified, or claim the final fixes are installed there.
- The normal app displays “Show reading saved on this device · cloud sync needs a server update.” Original text/audio work; cross-device episode-reading synchronization and cloud word evidence remain unavailable until the separate backend release follows the required PR/main workflow.

Local verification logs are retained under ignored `.test-runtime/device-reading/`. Real transcripts and account credentials were not committed.
