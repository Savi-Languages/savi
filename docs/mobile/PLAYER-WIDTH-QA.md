# Mobile player width rebuild — September 27, 2026

Source: `40b4f33b` (fix), `81490b55` (QA shell parity). This is a local
0.78.3 layout rebuild, not a production release. No backend or audio logic changed.

The mobile root is a column flex container. Its `.app` child has automatic
inline margins and previously had no explicit width. A long nowrap episode
title could size the entire player beyond the viewport. Setting the mobile
shell to `width: 100%; min-width: 0` lets the existing title ellipsis work while
preserving the shared 640px maximum width.

## Evidence

- New stylesheet regression failed before the fix, passed afterwards.
- All 99 mobile tests pass on clean committed source; mobile TypeScript,
  QA/normal Android builds, and global version check pass.
- QA formerly embedded the player inside AppShell, whose width constraints
  masked the production bug. QA now uses the same direct `.app` root wrapper.
- Small Android emulator, portrait: long-title player/page both 320px. Removing
  the width constraints during the diagnostic reproduced a 488px page, with
  the settings button offscreen. Restoring them returned the page to 320px.
- Emulator landscape: page/viewport both 569px. With the QA-only toolbar hidden
  to match production's available height, controls end at the 320px viewport
  bottom. Screenshots inspected in both orientations.
- Pixel 8, regular signed-in app: installed with `adb install -r`, no data clear.
  The same Japanese episode title now fits a 411px page/viewport; the settings
  button ends at 399px. Screenshot confirms wrapping subtitles, title ellipsis,
  and visible settings, total duration and sleep controls.
- Saved episode and paused position are unchanged across installation:
  `S01E01 第1話 手長エビのエチュベ`, 1,412,421ms (23:32.421).
- On-device APK SHA256 equals the built APK:
  `df155a07faa418e6949352f4d1d62d8b595e09527512c26ff8a0436a7cb2b4c2`.

Screenshots: `/tmp/savi-width-emulator-portrait.png`,
`/tmp/savi-width-emulator-landscape.png`, `/tmp/savi-width-pixel-fixed.png`.
Prior APK retained in
`savi-rollout-backups/20260927-player-width/Savi-0.78.3-before-width-fix.apk`.
Unrelated dictionary work was excluded from the clean build and left untouched.
No merge, production deployment, desktop rebuild or iOS-device verification.
