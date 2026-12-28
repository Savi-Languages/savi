# Savi mobile

Bundled React UI in native Capacitor hosts for iOS and Android. Uses the same Savi
cloud and Supabase account as desktop. No localhost service is required.

## Source and test map

| Folder | Purpose |
| --- | --- |
| [Android main](android/app/src/main/) | App entry, playback, capture, storage and native bridges shipped with Android |
| [Android unit tests](android/app/src/test/) | Local JVM tests, including playback timing and state |
| [Android device tests](android/app/src/androidTest/) | Playback resumption on a device or emulator using the separate QA package |
| [iOS](ios/) | App, capture and transcription targets |
| [Device flows](qa/flows/) | Maestro playback, import, study and recovery scenarios |
| [Fixture data](qa/fixtures/) | Synthetic Anki collections and a CSV used by tests and QA builds |

The Java package directories follow the Android source sets. Keep their names
in sync with the manifest and native classes. Follow the [device QA guide](../../docs/mobile/QA.md)
for platform requirements and setup.

## Build

From the repository root, `pnpm install --frozen-lockfile`. Supply the existing
public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in gitignored `apps/.env`.
These are public client configuration; never put provider keys or a service-role
key in the app. Set `VITE_SAVI_API_URL=https://savi.tianxiaocao.com` in the build
environment for the mobile build only. The app uses that origin for its API
requests. The Firebase Hosting origin `https://savi-languages-prod.web.app`
is also supported. Keep this setting out of shared web configuration.

Ordinary mobile builds stop before packaging if any of those three public values
is empty, so an unusable app cannot be installed. The explicitly isolated QA
build may omit them because it never authenticates or writes the personal
account. The QA health check uses the configured origin when present and
defaults to `https://savi.tianxiaocao.com`.

Use Node 22 and the root pnpm pin. For Android on Windows, macOS or
Linux use SDK 36, NDK 28.2.13676358 and JDK 21. For iOS use macOS
with Xcode and iOS Simulator. Choose `pnpm build:android --qa` or
`pnpm build:ios --qa` for one isolated QA app.
Runtime minimums: iOS 16.4 (the bundled native speech engine minimum) and Android 8.0 (API 26).
Set `JAVA_HOME` and `ANDROID_HOME` for your installation. On this Mac:

```sh
export JAVA_HOME='/Applications/Android Studio.app/Contents/jbr/Contents/Home'
export ANDROID_HOME="$HOME/Library/Android/sdk"
node apps/mobile/scripts/build.mjs all
node apps/mobile/scripts/build.mjs all --qa
```

Use `ios` or `android` instead of `all` to build one platform. The script syncs
bundled assets before compiling, produces debug APKs and ad-hoc signed simulator
ZIPs in `artifacts/mobile/{app,qa}`, and propagates build failures.

Normal app: `com.savilanguages.mobile`, **Soak**. QA app:
`com.savilanguages.mobile.qa`, **Soak QA**. QA is compiled separately, uses
synthetic local review data and spoken media, and never authenticates or writes
the personal account. Its only public request is the read-only health check.
Normal auth uses `savi://`; QA uses `savi-qa://` so it cannot steal normal callbacks.
Both native builds reject a mismatch between the synced bundle and app identity.

## Install

Use the intended device from `adb devices`; set `SAVI_SIMULATOR_ID` from
`xcrun simctl list devices`. Explicit IDs avoid disturbing another running app.

```sh
adb -s emulator-5554 install -r artifacts/mobile/app/Savi-app-debug.apk
# Unzip Savi-app-simulator.zip, then:
xcrun simctl install "$SAVI_SIMULATOR_ID" /absolute/path/App.app
xcrun simctl launch "$SAVI_SIMULATOR_ID" com.savilanguages.mobile
```

The iOS ZIP is for Simulator. To produce a development IPA using an existing
team and provisioning profile, set `SAVI_DEVELOPMENT_TEAM` and run
`node apps/mobile/scripts/build.mjs ios-device`. The script does not register
devices, change provisioning or accept agreements. The existing profile must
include the target phone; a successful signature alone does not establish that.
No store signing or publishing is automated. Android APKs use the local debug
certificate, suitable for development installs rather than a store release.

## Runtime

- Supabase refresh sessions: iOS Keychain; Android KeyStore AES-GCM. PKCE callback
  accepts only `savi://auth/callback?code=...`, never arbitrary redirect tokens.
  Password sign-in does not require the callback; email/OAuth callbacks need
  the existing Supabase project's redirect allowlist configured before use.
- Native AVPlayer / Android foreground Media3 ExoPlayer service own playback timing,
  sentence endpoints, media controls and interruption handling. Shared React
  views retain the learning flow, progress, speed and review semantics.
- Drive recordings download through FileTransfer with bearer headers into
  account-scoped native cache files. Transcripts/library/API reads are cached;
  offline activity uses the existing idempotent outbox. Explicit AI calls need
  a connection. Previously loaded/generated card details can reopen offline.
- Played media uses an evictable cache. Explicit episode downloads persist in
  app storage until removed; changed Drive revisions download fresh copies.
  Recordings must first be synced from desktop using the existing Drive setup.
  Android can also record permitted device playback and refresh AnkiDroid study
  evidence after explicit consent. Desktop AnkiConnect remains a separate source.
- iOS required-reason API declarations cover app-only preferences and file
  metadata, following the [Preferences](https://capacitorjs.com/docs/apis/preferences)
  and [Filesystem](https://github.com/ionic-team/capacitor-filesystem/blob/main/README.md)
  plugin requirements. Store privacy disclosures still require release review.

Use the [acceptance criteria](../../docs/mobile/ACCEPTANCE.md) and
[device QA guide](../../docs/mobile/QA.md) to verify each target build. Additive cloud study endpoints
include dictionary/card support deployed with Reading on September 14. The
`POST /v2/study/episode` rollout is verified in [cloud rollout](../../docs/mobile/CLOUD-ROLLOUT.md).

## Android resumable media controls

The existing native player also exposes a platform `MediaBrowserService` to
trusted system controllers. This uses the existing platform MediaSession (no
second player or parallel Media3 session). Android can discover the last episode
and restart playback without launching the WebView, including after service
termination or reboot. Browsing recents is silent and does not start a foreground
service. User-initiated Play promotes the service before requesting audio focus.

The account, local audio URI, episode metadata and speed are stored privately on
device; position uses the existing account/episode checkpoint. No credentials or
autoplay/sleep intent are persisted in this descriptor. Explicit dismissal and
sign-out revoke it; temporary previews never replace it. Removed/evicted audio
is not offered for cold resumption: reopen the episode in Savi to download it.
Paused foreground playback can retire after ten minutes; resumable controls are
then owned by Android. Visibility depends on system media settings and cannot be
guaranteed indefinitely, after force-stop, or after user dismissal.

## Emulator handoff on this Mac

`Savi_Mobile_QA` / emulator 5554 holds the user's normal signed-in app.
The user authorized authenticated QA there on September 14; preserve its data.
Keep its AVD configuration at 3072 MB RAM and `hw.keyboard=yes`; Android's secure
`show_ime_with_hard_keyboard` setting must be 1 so the soft keyboard is available
as well. The earlier 2 GB configuration produced system-app and Savi ANRs during
IME animation under severe guest memory pressure. These settings were corrected
without clearing app data. Verify real typing after boot before a user handoff.

Prefer the separate `Savi_Mobile_Small_QA` / emulator 5556 for synthetic tests
unless the user authorizes QA on 5554. The QA bundle has separate app data. Shut
it down when finished to reduce resource contention. Never run QA flows or
replace/restart emulator 5554 while the user is signing in. Do not change another
simulator or the global GitHub account to run this lane.
