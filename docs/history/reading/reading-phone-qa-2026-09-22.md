> **Historical evidence.** These results apply to the revision and environment tested.

# Reading on the physical Pixel — 2026-09-22

> **Historical evidence.** These observations apply to the revision and environment described here. Recheck the current revision before relying on them. [Docs guide](../../README.md#which-docs-to-use)

Savi 0.75.2 was installed over the normal `com.savilanguages.mobile` app on the physical Pixel 8, preserving sign-in, shows, and saved data. The source includes the newer reader playback/dictionary work (`1c283496f`) as well as the show-reading feature, merged into a feature branch based on main. No main merge or production deployment was performed.

## Bugs reproduced and fixed

- Captured audio could show a zero duration in the native reader despite a known catalog duration. Playback snapshots now use that duration until the engine supplies one, and metadata updates publish a fresh snapshot. On the Pixel, Antihero episode seven now shows 44:33 and episode eight 36:02.
- With sentence mode enabled, Android sends `timeupdate` before `ended`. The first event consumed the sentence boundary; the second incorrectly finished the entire episode and opened the next one. The player now retains the boundary-stop reason until another play or seek. Repeated native ended snapshots are also covered. Both new regression cases failed before the fix and pass afterward.

## Physical-device acceptance

Tested through the mirrored Pixel UI with its real signed-in library:

- All 18 existing shows were available; Antihero opened its ten episodes.
- An episode opened as readable Japanese subtitle passages with original audio.
- Sentence mode stopped episode eight at 0:10 and displayed Replay / Continue / Study without changing episodes.
- With sentence mode temporarily disabled, the native media session advanced continuously; playback was then paused.
- The Reading screen displayed episode eight as a Continue reading preview. Opening it restored the saved audio position to 36,100 ms.
- The explicit Next episode action on episode seven opened episode eight, retaining its saved 36,100 ms position.
- The false episode-seven completion caused during reproduction was undone through the reader UI; the episode list again showed it unfinished at 0%, with playback reset to zero. Sentence mode was restored to enabled and playback left paused.

The installed APK and final build have the same SHA-256:
`df77121657bc5b4443fae9ec5cf49cc91a9b0c5f5e4316b41bfc88e390f0960c`.

## Automated checks

- ReadingPlayer: 12 tests passed, including sentence and clip boundaries followed by a genuine end-of-file event.
- Mobile TypeScript suite: 83 tests passed.
- Android JVM suite: 26 tests passed, including three duration cases.
- Show-reading browser suite: 10 tests passed across desktop and small-phone Chromium (browse, resume, next episode, old-server local persistence, offline audio, cross-language previews, and delayed audio restoration).
- Workspace TypeScript checks passed; Android debug APK built successfully.

## Boundaries

The manual next-episode action was verified on hardware. Automatic handoff at the actual end of a complete episode, notification deep links, and background playback were not reverified in this pass. Native media state and advancing timestamps establish playback control; this report does not claim an independent acoustic recording check.

Cloud word evidence remained unavailable in the reader; text and original audio worked. Cross-device reading synchronization and a backend release remain separate work. The laptop app was not reinstalled during this phone pass.
