# @savi/mobile

The native iOS companion shell: **Capacitor wrapping the `@savi/web` build**.
The phone is a PLAYER — re-listen (streamed from the user's Google Drive),
review, stats. Capture on mobile is OS-forbidden and stays off this platform
by decision (CLAUDE.md). No UI code lives here: `@savi/ui` remains the single
source of truth across desktop, web, and this shell.

## Build & run

```bash
pnpm --filter @savi/mobile run sync   # vite-build apps/web → webdist/, cap sync ios
pnpm --filter @savi/mobile run open   # open in Xcode (or build headless below)
```

Headless: build `ios/App/App.xcworkspace`, scheme `App`, for the simulator,
then `xcrun simctl install` + `launch` the built `.app`.

Shared auth env comes from `apps/web/.env` (gitignored): `VITE_SUPABASE_URL`
and `VITE_SUPABASE_ANON_KEY`. The mobile-only `build:web` command injects
`VITE_SAVI_API_URL` directly; do not put that production URL in the web app's
shared env, because ordinary web builds must keep using their same-origin
`/v2/**` proxy.

## Decisions baked in (and why)

- **`VITE_SAVI_API_URL=https://savi-languages-prod.web.app`** for now — the
  Firebase Hosting origin, whose `/v2/**` rewrite fronts Cloud Run. Not the
  custom domain: `savi.tianxiaocao.com` got SNI-filtered (TLS reset mid
  handshake) on a US carrier hotspot during dogfood (2026-08-31) while the
  same Firebase IP under the `web.app` name worked. Founders' call pending on
  the API domain.
- **`CapacitorHttp` enabled**: native-side fetch, the desktop's Tauri-Rust-
  fetch move — inside `capacitor://localhost` there is no same-origin proxy
  and the cloud's CORS allowlist is Firebase origins only. Productization:
  allowlist this shell's origin instead and turn it off.
- **`UIBackgroundModes = [audio]`**: the reason the shell exists. Verified on
  the iPhone 17 simulator: playback of a Drive-streamed episode continued
  through screen lock, media session registered in Now Playing.
- **No service worker** under the capacitor scheme; playback takes
  `audioSource`'s drive-blob fallback (whole file, no ranges). Fine for
  condensed episodes; revisit with App-Bound Domains if ranges matter.

## Verified E2E (2026-08-31, iPhone 17 sim)

Boot → Supabase sign-in → Re-listen grid lists the full Drive library
(12 shows / 33 episodes) → episode player renders the sidecar transcript →
audio streams from Drive → **keeps playing with the screen locked**.

## Known follow-ups

1. Safe-area insets: the header collides with the iOS status bar
   (`viewport-fit=cover` + `env(safe-area-inset-top)` padding in the web app).
2. Now Playing metadata shows placeholder title — wire real MediaSession
   metadata (episode title, show, artwork) so lock-screen controls read right.
3. App icon + splash are Capacitor defaults.
4. Run on a physical iPhone (needs an Apple dev cert; free cert re-signs
   weekly, the paid account makes TestFlight possible).
5. Android: `cap add android` when someone wants it — same webDir.
