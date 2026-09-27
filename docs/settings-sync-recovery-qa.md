# Settings and desktop sync recovery — 2026-09-27

## Source and installation

- Version: 0.78.1. Runtime source: `8f3db6dab` (settings recovery in `5c6b3c204`).
- Built from a clean `git archive` snapshot. The unrelated, unfinished Reader/Player dictionary changes in the working tree were excluded.
- Normal identifier `dev.leoncao.savi`, installed at `/Applications/Savi.app`. The running daemon's `/v2/info` reports `8f3db6da`, version `0.78.1`.
- Installed executable SHA-256: `9589a20c88f5f57a47b665cf8df8923f41530e11072ac3d636aa9a9c3cf682a1`.
- Recoverable old bundle: `/Users/khalifaibrahim/Projects/savi-rollout-backups/20260927-settings-recovery-0781/Savi-0.77.8.app`.
- Account data, library, credentials and permissions were not cleared. Capture state was empty before both app restarts.

## Regression checks

- Settings recovery tests: seven new cases failed against the old implementation. All ten recovery cases now pass, covering backoff, reconnect, single-flight requests, manual retry, token refresh, missing consent, offline handling, sign-out, account changes and cleanup.
- Existing token-refresh playback-preservation test passes; accepted children are not remounted.
- UTF-8 metadata and permanent-403 tests failed before the Drive fixes and pass afterward. One permanent upload error no longer aborts the other recordings, and failed recordings are not deleted.
- Clean-snapshot UI suite: **951 tests passed** with `--maxWorkers=2`. One unrelated ImmersionStudio timeout occurred during a concurrent native build; its isolated rerun and the complete bounded-concurrency rerun passed.
- Desktop suite: **50 tests passed**. Clean-snapshot UI typecheck, desktop TypeScript/Vite build, version consistency and diff checks passed.
- Best-effort Claude CLI critique exhausted its turn limit without returning a usable review; it is not counted as verification.

## Hands-on checks

- Browser fixture used the actual AuthGate and consent store with synthetic credentials and no real network writes. The narrow recovery card had separated controls, readable wrapping and no horizontal overflow. Restoring connectivity mounted the signed-in application without signing out.
- Regular installed Mac app restored the existing signed-in session and showed Re-listen instead of the stuck settings error.
- The first recovery-only build exposed the second blocker as a generic Google rate limit. Source inspection found character-based metadata truncation and all HTTP 403 responses classified as rate limits.
- The first pending Japanese-titled recording's `saviEpisodeId` key-plus-value was 162 UTF-8 bytes; another was 209. [Google's documented limit is 124 UTF-8 bytes including the key](https://developers.google.com/workspace/drive/api/guides/properties). Display fields now truncate by complete code points; durable identities fail safely rather than being truncated into collisions.
- With the complete fix installed, the upload batch finished and Settings confirmed `Library synced to your Drive`. Live Drive reads confirmed complete audio-plus-sidecar episodes increased from **71 to 84**, with no partial pairs. Newly uploaded/updated recordings include Grand Maison Tokyo episodes 1–11, Tagusari episodes 9–10, the previously blocked MrFuji recording, COTEN RADIO and GATE24. This verifies cloud availability, not that every recording covers a complete watched episode.
- Re-listen was left open and visibly showed Grand Maison Tokyo with 11 episodes. The sync completion message correctly retained one local episode whose disabled-take preference lives only on this computer; no cleanup was forced.

## Boundaries

- No backend deployment or production traffic changes. Commits were pushed to the existing feature branch; nothing was merged.
- Physical Pixel verification is pending: ADB reported no connected devices. Browser fixture evidence is not physical-device evidence.
- This task did not build/update the browser extension. Its companion version must be reconciled before a coordinated release.
- Existing mixed English/Japanese show labels can still split historical captures into separate show cards. This is distinct from the upload blockage and was not changed here.
