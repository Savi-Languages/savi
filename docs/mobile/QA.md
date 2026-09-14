# Native mobile acceptance — 0.61.0

Tested September 13–14, 2026 in `codex/native-mobile`. This branch integrates the
Reading work (PR60), Spotify app changes (PR59), and visible AI-generation action
(PR58). It does not merge or deploy those PRs. The normal native app uses the
existing Savi cloud and Supabase account. A separately identified QA app supplies
synthetic local records and audio; it cannot write the personal cloud account.

## Build and install

See [mobile README](../../apps/mobile/README.md) for reproducible builds and
installation. Outputs are under `artifacts/mobile/app` and `artifacts/mobile/qa`.
Android APKs use a development debug certificate. iOS Simulator ZIPs use ad-hoc
signing, required for working Keychain writes in the simulator. Neither is a
store release. Normal and QA packages use different bundle IDs and URL schemes;
both native builds reject a mismatch with the synced web bundle identity.

## Verified automated checks

| Check | Result and evidence |
|---|---|
| Shared UI after Reading integration | 736 tests / 79 files pass; `/tmp/savi-mobile-final-ui.log` |
| Returned session-restore error and retry | 1 additional test passes; `/tmp/savi-native-auth-restore.log` |
| Native TypeScript layer | 13 tests / 4 files pass; `/tmp/savi-mobile-final-unit.log` |
| Cloud mobile study + Reading | 8 integration tests pass; `/tmp/savi-native-final-cloud.log` |
| Desktop Drive sync | 29 tests pass after excluding Reading audio from the capture index; `/tmp/savi-native-drivesync-test.log` |
| Android file sandbox | 2 JVM tests pass: canonical aliases accepted; sibling and symlink escapes rejected |
| Android lint | Pass after minimum API and theme fixes; `/tmp/savi-native-android-checks3.log` |
| Bundle identity guards | Both platforms build the matching QA identity; mismatched normal identity is rejected |
| Browser mobile review | 42 Playwright checks passed across 320px phone, iPhone WebKit, Android, landscape, tablet and desktop; `/tmp/savi-mobile-webqa2.log` |

The browser suite above predates the final Reading integration. The Reading task
separately reports 18 reader viewport checks, six actual PDF viewport checks,
real browser Tiny Japanese ASR, and optional desktop alignment smoke tests. See
[Reading parity and limitations](../ondoku-reading-parity.md); these are not
claims that desktop-only tools ran on a phone.

## Native rendered acceptance

Hardware used: iPhone 17e Simulator / iOS 26.5, Pixel 6 emulator / Android API36, plus
an isolated Android emulator configured to 320 logical pixels wide. No physical
phone acceptance is claimed.

| Flow | Evidence |
|---|---|
| Normal app launch | Real AuthGate sign-in screen installed and rendered on both platforms |
| Native storage/network | Keychain or encrypted KeyStore credential round-trip/removal, native filesystem, HTTPS and file transfer checks pass on both platforms |
| Imported audio | Real blob materialization and native decode/playback pass on both; Android path canonicalization regression fixed |
| Foreground clip | Native bounded clip stops near 5s on both platforms |
| Background playback | 30.26s spoken sample continues with app backgrounded and ends on both platforms |
| Review | Native show-answer, dictionary-rich details, synthetic learning transitions and review selection pass on both platforms |
| Teaching preferences | Additional unknown word, text entry, keyboard dismissal, regeneration and saved success message pass on both; iOS final flow `/tmp/savi-final-ios-ui2.log` |
| Reader on both platforms | Native WAV, pause at 3s, continue to 7s, night colors pass; Android hardware Back closes settings. `/tmp/savi-final-ios-ui2.log`, `/tmp/savi-final-android3.log` |
| Rotation | Landscape renders and returns to portrait on both platforms; `/tmp/savi-final-ios-timers.log`, `/tmp/savi-final-android3.log` |
| iOS background deadlines | After Home and 12s in background: dynamic boundary stops at 12.0s; native sleep stops near 10s; `/tmp/savi-native-ios-background-final.log` |

Screenshots and Maestro command traces are retained under
`.test-runtime/native-qa/`. Executable flows live in `apps/mobile/qa/flows/`.
Timer start/finish flows must be separated by at least 12 seconds while the app
stays in the background; `node apps/mobile/scripts/check-background.mjs DEVICE_ID`
enforces that interval. Running them immediately one after another does not
establish background deadline behavior.

## Fixes found through native testing

- Registered the custom iOS bridge in SceneDelegate; otherwise launch was blank.
- Signed simulator bundles so Keychain storage works.
- Used the original bound WebView fetch for imported blob URLs; native HTTP
  cannot resolve those URLs.
- Canonicalized both Android app-data root and media path before sandbox checks.
- Waited for native decoding/initial seek before an early Play request.
- Kept sentence endpoints and sleep deadlines in native playback engines.
- Kept authenticated children mounted during token refresh and surfaced restore
  failures with retry. Native caches and queued activity remain account-scoped.
- Used a compact Next label at320px so the reader continuation control does not
  clip its text; its full accessibility label is unchanged.
- Corrected automation that scrolled away from the preferences success message,
  or looked for transient Pause after a short sentence had already ended.

## Remaining external acceptance

- **Live account sync is unverified.** The normal apps are installed for the user
  to sign in. No credentials were copied and no synthetic activity was written
  to the personal account. Real authenticated Drive downloads, cross-device
  changes and token refresh across prolonged offline periods still need a live
  signed-in run.
- The public cloud was 0.60.0 at inspection. New authenticated study/Reading
  endpoints must be merged/deployed before the public apps can use them. Fixture
  success is not production endpoint verification.
- Headphones, real incoming-call interruptions, OS eviction, long background
  sessions and physical-phone battery behavior remain device acceptance work.
- Imported Reading audio is a local disposable native playback copy; desktop
  capture, optional alignment runtime and local AnkiConnect remain desktop tools.
- A development iPhone IPA builds and passes strict signature verification with
  the existing STYLESGO LLC Apple development certificate/profile (expires
  August 31, 2027). That profile contains one device and **does not include the
  currently listed Khalifa iPhone 13 Pro**. The phone is unavailable. Its device
  provisioning must be updated when connected before installation; this is not
  an installable-on-any-iPhone or AppStore artifact. No registration, agreements
  or provisioning changes were made. Store release/disclosures remain undone.
- The desktop capture was active during this work. No installed desktop app,
  daemon or extension was replaced/restarted to test the combined artifact.
