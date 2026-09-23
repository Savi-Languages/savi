# Re-listen sleep timer device verification

Date: September 20, 2026. Local build: **0.74.0**.

## Source and installation

`codex/sleep-timer-native` integrates the sleep-timer changes on top of
`c71c0eb22` (`fix/android-duration-seek-metadata`). This preserves the duration,
seeking, lock-screen metadata and Anki fixes in the installed mobile app.
`codex/sleep-timer` retains the main-based desktop/web change and the optional
native deadline adapter. These are local feature builds, not production releases.

- Installed the normal Android app (`com.savilanguages.mobile`, versionCode
  74000) on Khalifa's physical Pixel 8 without clearing app data.
- Installed the separately identified QA app (`com.savilanguages.mobile.qa`).
- Built and installed `/Applications/Savi.app` on the Mac. Preserved the old
  0.72.1 bundle at `/Applications/Savi.before-sleep-timer-0.72.1.app`.
- Desktop Vite needs the existing public Supabase client configuration in its
  own gitignored `.env.local`, plus `VITE_SAVI_API_URL` at build time. The first
  local build exposed the missing configuration; it was rebuilt and verified
  against the user's existing signed-in library before testing.

## Android physical-device result

The test uses the actual shared `PlayerView`, `SleepTimerControl`, Capacitor
playback adapter and Media3 foreground playback service. It does not mock the
audio engine or accelerate the clock. The QA bundle's `?sleepTimerQA=1` page
creates a seven-minute local PCM fixture with quiet periodic tones. QA activity
stays isolated from the personal account.

1. Opened the real timer UI; selected 15 minutes, replaced it with 30 minutes,
   and cancelled. All controls behaved correctly.
2. Started the seven-minute fixture and selected the actual **5 min** preset.
3. Disconnected the WebView debugger, backgrounded the app and locked the phone
   about 48 seconds into playback. Read Android's native media session without
   running JavaScript in the app.
4. Native playback continued before the deadline and then reported
   `PAUSED(2), position=300178` (5:00.178). The phone was `Dozing`, and the
   keyguard reported `showing=true`, when this result was checked.
5. A subsequent native inspection returned the same paused position; playback
   had not restarted. During the run the screen briefly woke around installation
   of the separate normal app and was explicitly locked again. This was a real
   five-minute timer run with locked-screen expiry, not an uninterrupted
   five-minute screen-off measurement.
6. After unlocking, the player showed **5:00**, a Play button, and the cleared
   timer with "Sleep timer finished. Playback paused." Persisted position was
   **300359 ms** in the account-scoped position store.

The follow-up resume test found an Android lifecycle bug. Logcat reported
"Stopping service due to app idle" after the timer had paused playback. The
WebView retained its player, but the native plugin silently ignored Play when
its service no longer existed. The plugin now reports that specific state, and
the adapter reloads once at the retained position before playing. It preserves
metadata, playback speed and active deadlines, and respects a pause or close
during recovery. Unit regression coverage verifies recovery and cancellation.

The rebuilt app passed the physical-device regression: restored **300359 ms**,
explicitly stopped the QA playback service to reproduce Android idle cleanup,
pressed Play in the real player, and observed playback advance to **5:03**.
Paused again and read a persisted position of **302904 ms**. The timer remained
off. This used the actual native decoder and service, with no mocked playback.

In the normal installed app, opened **Antihero S01E09**, selected five minutes,
observed the countdown, replaced it with 15 minutes, and cancelled. All controls
passed. Played the real recording and paused at **4277 ms**, confirmed by the
Android media session. Left both apps paused with the timer off. The regular-app
screenshot is `.test-runtime/sleep-timer/phone-regular.png`.

The hook now forwards start/replacement/cancellation/cleanup deadlines to the
native adapter's existing `setSleepDeadline` method. This is required: relying
only on JavaScript timers would not establish locked-screen reliability.

## Desktop hands-on result

Using the newly installed Tauri app and the existing signed-in library:

- Opened the re-listen player, selected five minutes, and observed the countdown.
- Replaced it with 15 minutes and cancelled; the display reset correctly.
- Armed another five-minute timer and played an 11-second recording. Playback
  advanced normally, then stopped at the episode end and cleared the timer.

A full five-minute deadline run in the installed desktop app was not performed;
deadline expiry and saved-position behavior have browser integration coverage.

## Automated checks

- 14 focused timer hook/control tests passed, including native deadline forwarding.
- All 80 mobile TypeScript tests passed after adding service-recovery regressions.
- Android `PlaybackDeadlineTest` passed.
- Shared UI typecheck and Android/desktop builds passed; global versions match.
- Native-branch full shared UI suite: 837/838 passed on the first run. The existing
  `ImmersionStudio` "Reveal dialogue" timing failure passed all four tests when
  rerun alone. Do not describe the initial full-suite run as entirely green.
- Earlier desktop/web branch verification: 714 UI tests and 18 browser integration
  checks across six viewport/browser configurations passed before native wiring;
  the changed native-wiring hook and controls were rerun afterward.

## Remaining boundaries

- No physical iPhone was connected. Existing iOS native deadline support is wired
  through the same adapter, but this task does not establish physical iOS behavior.
- No overnight/Doze stress run, interruptions from calls/headphones, or desktop
  system-sleep test was performed.
- No PR was merged and no hosted or store release was deployed.

## Reproduce

Build using `node apps/mobile/scripts/build.mjs android --qa` with the Android
SDK and JDK configured as described in the mobile README. Install the QA APK on
an explicitly selected physical device and open `https://localhost/?sleepTimerQA=1`
in that app's debug WebView. Select the five-minute preset in the player, close
the debugger, background/lock the phone, and observe the native media session
through the deadline. Reopen the player to check its position and resume behavior.

Artifacts from this run are under the local worktree's
`.test-runtime/sleep-timer/`: countdown screenshot, start timestamps, native
media-session observations, and the device driver scripts. They are not committed
and do not contain personal account credentials.
