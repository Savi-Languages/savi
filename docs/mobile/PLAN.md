# Native mobile implementation acceptance plan

Baseline: origin/main 63c144ec (PRs 56 and 57). Isolated codex/native-mobile worktree.

## Architecture decision

Use Capacitor 8 with bundled shared React UI, Xcode/Swift and Gradle/Java projects.
Tauri mobile is viable, but this desktop crate embeds capture, Whisper, FFmpeg and a localhost daemon. A separate Capacitor host avoids shipping or porting those desktop-only dependencies, provides maintained lifecycle/HTTP/file APIs, and preserves React and cloud contracts. No UI framework rewrite or second personal database.

Production and development mobile builds use https://savi.tianxiaocao.com and the existing Supabase project. Synthetic QA is a separately identified, offline fixture mode; no personal account mutations. Native files are disposable account-scoped media caches. The cloud remains authoritative.

## Acceptance inventory from current source

| Source | Feature | Mobile acceptance |
|---|---|---|
| auth/AuthGate, LoginForm | email/password, refresh, consent, sign out | native persistence, restart, failure/retry; same account |
| RelistenPage, EpisodeList, driveLibrary | shows/episodes, synced library | Drive audio/sidecars; honest local-only boundary |
| NetflixImportSection/Preview, MediaPage | CSV history, show/movie metadata | native file picker, preview, dedupe, targets |
| PlayerView, audioSource, clipPlayback | audio, timed lines, resume, rate, heard events | nonempty decoded media, timing, interruption, background boundary |
| WatchingReview, watchReview | episode selection, known, remembered, due dates | immediate queue removal, known projection, retry safety |
| EpisodeDiscoveryPanel, TargetWordsPanel | 20 hover admissions, 10 AI discoveries, targets | existing cloud limits and complete Anki/Savi baseline |
| ImmersionStudio | paused moment, scene search, listen/watch/explore | synced sidecar/audio, explicit generation, source grounding |
| ReviewCardDetails, ReviewSentence | screenshot, reading, pitch, RTK, lookup, multiple unknowns | cloud alternatives to daemon services; tap controls |
| ReviewPromptEditor, reviewCard | saved details, manual Generate AI details, preferences | protected output schema, cached results, retry |
| ReviewView, StatsPage, WordList | flashcards, knowledge, listening history | existing cloud derivation and idempotent event queue |
| SettingsPage, DriveSyncSection | settings, sync, sign out | supported controls, native browser, cache/account isolation |
| desktop capture, AnkiConnect, takes/synthesis | local integrations | desktop content source, no pretend recording or localhost controls |

## Verification stages

1. Unit/regression targets before changes: routing to cloud, immutable review retry IDs, account-scoped cache and auth redirects.
2. Native projects build and launch in iOS simulator and Android emulator.
3. Real rendered workflows in isolated fixtures: review, rich details, preferences, dictionary, audio, known/remembered, offline/error/reconnect and restart.
4. Small screens, safe areas, keyboard, larger text, rotation, touch controls, navigation and foreground/background.
5. Read-only public service checks; authenticated live checks only with an existing authorized session. No fake activity in personal history.
6. PR, build artifacts, install commands and precise unverified/signing requirements.

## Primary platform references

- https://capacitorjs.com/docs/apis/http — native fetch; large media uses file transfer instead of base64 bridge.
- https://capacitorjs.com/docs/apis/app — app state and Android back handling.
- https://capacitorjs.com/docs/guides/deep-links — authenticated callback routing.
- https://developer.apple.com/documentation/ReplayKit — app recording framework, not arbitrary DRM capture.
- https://developer.android.com/media/platform/av-capture — capture depends on user consent and source-app policy; cannot promise arbitrary streaming capture.

## Failure and rollout boundaries

Cloud additions must remain additive and authenticated. Keep capture and Spotify contracts unchanged. Do not deploy or merge from this worktree. Missing live backend routes must be reported explicitly, not mistaken for passing fixture coverage. Distribution requires signing credentials and platform agreements; simulators/emulators do not establish real-device or store readiness.
