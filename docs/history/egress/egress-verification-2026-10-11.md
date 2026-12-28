> **Historical evidence.** These results apply to the revision and environment tested.

> Historical report. Current release status: [October 11 final readiness](egress-final-readiness-2026-10-11.md).

# Final Pixel egress verification — October 11, 2026

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](../../README.md#which-docs-to-use)

## Installed client and result

Normal `com.savilanguages.mobile` Savi **0.79.1**, installed with `adb install -r` on the physical Pixel 8 / Android 17. User data was not wiped. Initial tested runtime was 3f723e01; the final tested runtime is **bcb1cda8** (the same native Retry change is **69ef9d78** on PR #72). Final APK SHA256: `4821fc9c97d59ffb8a4b28db9f6969f790798a4646c96bc3f7e0bb5d76c0b2ca`.

The normal desktop remains 0.79.1 runtime 3f723e01, with the installed desktop navigation checks recorded October 10. The additional October 11 change only affects the native playback adapter; desktop HTML audio does not use it. No desktop replacement was needed for that native-only fix.

## Physical checks

- Native Android MediaSession, not only the WebView clock, confirmed PLAYING at 1.1× with no error.
- Full player → compact → Settings → Reading → full preserved the current episode and continued its clock. The final build continued from 5:33 through 7:22 during the repeated navigation sequence, and later paused at 8:26.
- The initial build continued natively while backgrounded (2:35 → 3:25); a process restart restored paused position at 3:36 and explicit Play resumed it. These checks preceded the additional native Retry guard. Final-build background playback was then rechecked with HOME: the native engine continued from **8:36 to 9:19**, at 1.1× with no error; recovery and navigation were also rechecked.
- Sustained foreground playback crossed multiple 20-second library-refresh and 60-second overlay opportunities without repeated full-study downloads in the sampled Cloud Run logs.
- An initial retained-episode load failed. The exact original load failure was not attributed. Investigation did establish a separate recovery defect: Retry resolved the same cached native URI, and the adapter treated it as an already-loaded healthy player.
- A red/green regression now requires Retry to reload a failed same-URI native player while preserving healthy same-URI playback.
- Real-device fault test: temporarily remove read permission from **only the account-scoped cached audio file**, cold-start, observe native decode failure, restore its original `0600` permission, press Retry. The same cache URI successfully reloaded at **5:26**, then played from **5:33**. Original recording and Drive object were untouched. Cache permission was verified restored.

## Network evidence and limits

Latest captured final-build window starting `2026-10-11T21:24:00Z` contains one `/v2/study/episode` 200 response, **178,906 bytes**, at 21:24:22, and two `/v2/study/coverage` 404s, **152 bytes each**, at 21:25:22 and 21:30:38. The second probe follows the five-minute legacy cooldown; neither caused a full-analysis fallback. The sampled window ends after 21:32 UTC. Requests identify the Pixel Android 17 user agent. The window includes controlled failure/recovery, playback and navigation; it is not a billing benchmark. Earlier study calls corresponded to deliberate episode changes or process restarts. No automatic full-download fallback followed the legacy coverage error.

Production still serves `savi-cloud-mobile-d5a601c0` at **100%** traffic. New backend coverage is not live. Physical client tests do not establish the behavior or latency of unmerged backend code in production.

## Automated and independent checks

- Seven focused native adapter/audio identity tests pass on both the client PR and integration source. The new Retry test fails on the old adapter.
- All 120 mobile tests (26 files) pass on the client branch. The normal APK build includes TypeScript checking.
- #86: Reading query collision test fails before the fix with `prepared statement sqlx_s_30 already exists`, passes after it; ownership and concurrent progress single-winner test passes. One connection is used for the 4,096 preloaded statement names.
- #85 after extraction: four isolated PostgreSQL consistency/workload tests, six study/gzip tests and PostgreSQL all-target compilation pass. Captured K_SERVICE fixture output verifies structured WARNING severity on rejected cursors.
- #90 extraction: seven study/coverage/gzip tests pass.
- Claude Code CLI explicitly used **claude-opus-5-5**. Incremental reviews found no blocking code defects in #86 fix, #85 scope/warning changes, #90 extraction or #72 native Retry guard after examining the native shim. This does not approve the outstanding broader #72 work or close #85's latency gate.

## PR readiness

- **#86:** requested Reading pooler fix and architecture documentation are pushed; consolidation tracked by SV-62. Old changes-requested verdict dismissed for re-review, not approval.
- **#85:** narrowed to SV-61 database/settings/gzip controls. Coverage moved to **#90 / SV-63**. Regressed cursor publication now emits actionable WARNING diagnostics without relaxing stale-writer protection. **Regional gate completed later this day:** real saved-deck comparisons exposed a serial-read regression; a single-statement typed-array restore fixes it. See [latency measurements](egress-latency-2026-10-11.md), including the measured delta-query tradeoff and method limits.
- **#90:** extracted coverage route is draft, blocked on #85 and its documented contract/efficiency/version reconciliation with #72.
- **#72:** final physical egress/navigation/Retry check is complete, but broader native accounting, translation recovery and dependency-stack gates remain. Keep draft. ASB #53 stays draft with it; #51 is its separate backend-version predecessor.

No PR was merged. No production backend, migration, or traffic promotion was performed. Do not interpret green no-op/skipped CI deploy jobs as backend deployment or native build evidence.
