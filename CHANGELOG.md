# Changelog

## 0.79.0 — Immersive reading and sentence study

- Add an account-owned Reading library with text, PDF, subtitle/JSON, and original-audio imports; synced progress, bookmarks, archive, chapter navigation, and independent reading and listening positions.
- Add an immersive Japanese reader with hiragana furigana, offline JMdict definitions, RTK kanji stories, sentence translation, known-word tracking, and direct vocabulary/review actions without implicit learning events.
- Add sentence and passage playback, speed and loop controls, intensive listening, alignment recovery, local Whisper transcription, optional stable-ts alignment, Drive audio, and clear unavailable-audio states.
- Add durable Reading exports for Anki and JSON, including original sentence audio where available, plus retryable sync and export queues.
- Add Spotify song/podcast review source links and explicit untimed-text cards, shared with the Spotify Web extension adapter. Untimed text never pretends to have exact line audio. Existing knowledge, schedules, and manual AI details remain shared across devices.

## 0.78.0 — Re-listen sleep timer

- Choose 5, 15, 30, 45, 60, or 90 minutes from the moon button beside the re-listen playback controls. See the remaining time, restart with a different duration, or cancel without pausing.
- Expiry pauses the episode using the existing playback path and saves your place. The timer counts elapsed time, including pauses, and clears when the episode ends or the player closes.
- Expose an optional native deadline hook for mobile playback adapters, including cancellation and cleanup. The adapter itself is delivered in #61.
- Check deadlines on media events and page restoration as well as browser timers. A fully suspended browser may delay pausing until it delivers an event again; physical-device lock-screen behavior still needs device testing.

## 0.77.66 — Account settings and Drive recovery

- Retry unavailable account settings automatically and with a Retry now button, keeping capture and sync gated until the account is verified.
- Keep account-switch responses from restoring another account's settings and retry partially failed preference loads.
- Show bounded Drive failure details without Google's free-text response, preserve failed recordings locally, and continue trying other recordings.
- Retain the full Drive episode identities and UTF-8 metadata limits already on main.

## 0.77.65 — Bounded retry-safe listening

- Atomically deduplicate listening uploads with immutable event IDs and bounded receipt retention.
- Reject native retry uploads on older servers through a receipt-required route, preserving queued activity through rollout and rollback.

## 0.76.13 — Review clips on web Drive survive the index upgrade

- On the web, review clips from a Drive episode no longer fall back to synthetic speech after the desktop's background index upgrade replaces that episode's audio during an open session. The service worker remembered each Drive file's size for its whole lifetime, so it kept describing the upgraded file with the old size and the client never noticed the file had changed. It now confirms the size on every request, in parallel with the audio fetch, so an unchanged file costs no extra round trip; a changed size re-asks for the right bytes.
- `clip_playback_failed` reports why a clip failed (`stale_index`, `transport`, `http_error`, …) instead of `no_index` whenever the failure passed through the clip-byte cache. A failed speculative warm-up is still silent.

## 0.76.12 — Resume points that can't be overwritten by a failed read or another account

- A cloud read that fails or hangs no longer counts as an answer. The player used to treat "couldn't say" as "use the local copy": opening an episode while the read failed but writes worked replaced the other device's newer position with a provisional local one. The read is now retried (2 s, 5 s, 15 s, 30 s, then every minute), and the local row stays provisional until a real answer arrives or the listener seeks; the paused-player re-check works the same way.
- A newer cloud position now replaces a saved resume point still waiting for the player to load that far (the `<audio src>` fallback over an unindexed file knows only the first fragments at first). Before, the older spot won and the next save overwrote the newer one. A seek the listener made is never replaced.
- Resume points on the device belong to the signed-in account. On a shared device, one account's local position no longer resumes another's episode or reaches the other account's cloud. Positions saved before this version have no known owner: the first account to open the episode adopts them, ranked below any position that account has saved anywhere.
- An episode link resolves by either of its tokens: a hashed link (made before 0.76.9, or on a device with only the daemon copy) still finds the episode when the library returns its Drive copy, instead of declaring it gone and leaving the page.
- Review clips survive the background index upgrade replacing an episode's audio while a review session is open. Every range response carries the file's size; when a clip read shows the file changed since it was indexed, the index is read again and the clip retried once, instead of decoding to an empty buffer and falling back to synthetic speech (`clip_playback_failed` reason `stale_index` if it still can't).
- The whole-episode blob URL created when streaming falls back to `<audio src>` mid-play is released when the player closes or its source starts over.

## 0.76.11 — The seek bar stays where you put it

- After moving the playhead, the bar and time no longer flash back to 0:00 before playback resumes at the new spot. Some mobile engines keep reporting the old position until the target's audio has arrived, and the bar followed it; it now shows the seek target until the player confirms it (or until playback clearly runs from elsewhere), including through recovery reloads and the fallback to plain playback.

## 0.76.10 — A seek made while an episode opens is kept

- Moving the playhead right after opening an episode no longer jumps back (to the start or the saved resume point) before landing. With the streaming player, Chrome reports the duration a moment before the episode's metadata; the seek held for that moment was applied early, and the open's resume step then restored the saved spot over it. A seek made while opening is now that open's resume point.

## 0.76.9 — Episode links open without loading the library

- A reloaded or restored episode link opens from that episode's own files: two small Drive requests, instead of listing and hashing the whole library (and without waiting for the sync settings first). A Drive episode's URL now carries its audio file's Drive id, which is already opaque; an episode with no Drive copy keeps its hashed token, and old links still resolve the old way. Not the capture id, which is the platform id or a title slug — what you watched. Shows keep their hashed tokens; analytics still sees only `:episode`.

## 0.76.8 — Steady seek bar; faster restored episode links

- Dragging or tapping the seek bar no longer sends the playhead back to the start first. It used to seek on every movement — touching near the knob jumped playback there, each tiny move restarted the stream's loading, and the playing position kept pulling the knob back mid-drag. The bar now previews where you drag and seeks once, on release (keyboard arrows still seek at once).
- Opening a show or episode from a restored or reloaded link waits on far fewer round trips: the Drive library is listed 1000 files per request instead of 100. (Resolving the link's opaque tokens costs ~40 ms even for 2000 episodes — not the wait.)

## 0.76.7 — A streaming player on every platform

- Episodes start within moments of opening, know their full length at once, and a drag goes straight to where you dropped it — loading from there — on every platform. The re-listen player now streams audio itself (Media Source Extensions) instead of leaving loading to each browser's `<audio src>`, which with fragmented MP4 failed differently everywhere: desktop Chrome and the Mac app downloaded the whole file first, Android Chrome grew the duration as it loaded (0:30 → 1:30 → 30:00), and Firefox snapped a drag back near the start. It fetches only the audio from the playhead onward (one fragment first, then growing chunks, a few minutes ahead), abandons a chunk when you seek, and works the same over the daemon, Drive on the web and Drive on the desktop; iPhone/iPad use Apple's ManagedMediaSource. A browser without MSE, or a plain MP4, plays through `<audio src>` as before; so does a stream whose fetches keep failing, at the same spot.

## 0.76.6 — An up-front index in every episode

- Every episode and recap also carries a compact up-front `sidx` index (standard MP4, lossless): the streamer reads the exact length from it, and plain `<audio src>` readers can seek with it. Existing audio is upgraded in the background — local files by the daemon on start, Drive files by the desktop app's audio upgrade pass (`POST /v2/audio/fragment` now inserts the index; its "already done" means indexed, not just fragmented). Older clients keep playing upgraded files, review clips included. On the `<audio src>` fallback the player uses the library's length and holds a resume point or seek beyond what has loaded until it can get there, instead of resetting to 0.

## 0.76.5 — Screen-off re-listen time reaches the cloud again; resume edge cases

- A position saved while the cloud's answer is still pending stays on the device as *provisional*: leaving before the answer and reopening re-runs the follow decision instead of letting a quick Play's fresh clock beat the other device's newer spot. Coming back to a paused player gets the same protection while its re-check is in flight, and a condensed-mode intro skip no longer counts as listening when deciding whether to follow a late answer.
- After the first 404 from `/v2/playback-positions` (a cloud older than the app), the client stops calling it for the rest of the session instead of logging a 404 on every open and every 30 s.
- A stale Drive-sync settings load can no longer overwrite a newer one, or repopulate the store after sign-out. An autocaptured element path that holds a link and a backslash is dropped whole: the SDK leaves backslash-quote ambiguous, and any attempt to parse it could leave link text behind.

- Engaged time is stamped in whole milliseconds. 0.76.4's screen-off credit could split a block between milliseconds; the cloud rejected that row (422), and because the offline queue drains in order, every event queued after it stayed on the device. Already-queued rows are rounded on the way out, so the stuck queue drains on the next visit (asbplayer twin: the same clock fix).

## 0.76.4 — Survive a discarded tab; resume every episode

- Every screen has its own URL (`/relisten/show/<token>/episode/<token>`, `/stats/words`, …). When Chrome on Android discards a backgrounded tab and reloads it, the app reopens on the same screen instead of the home screen, and the phone's back gesture walks back through drill-downs (tab switches replace, so Back never steps through visited tabs). Shows and episodes appear in the address only as opaque tokens, never titles — nothing about what you watch lands in browser history, Chrome Sync or a shared device's back stack. A default tab has no URL of its own. A show or episode URL whose library can't be listed right now keeps its place and offers Retry, rather than bouncing elsewhere.
- Each re-listen episode remembers where you left it — locally first, then in the cloud (`playback_positions`, `GET`/`PUT /v2/playback-positions/{sha256(episodeKey)}`, last-write-wins on a server-clamped clock) — so opening it seeks there without auto-playing, on this device or another. Saved every 5 s while playing, on pause, and when the page is hidden, frozen or closed — only when the position changed, and only once it is really the listener's (never before metadata, never a reload's 0). Coming back to a paused player follows a newer spot from the other device; finishing an episode resets it to the start.
- Screen-off listening now also counts heard lines (and speech stats), not only engaged time: a long timeupdate gap is credited across every line it crossed when wall time covers it. Seeks re-anchor both clocks, Play anchors the engagement clock (so a lock-screen resume counts), and a buffering stall no longer throws away the next screen-off gap (asbplayer twin: the same clock change).
- PostHog never sees the new URLs' titles: URL properties are rewritten to route templates, clicked text, attributes and link targets are masked, and session replay, feature-flag calls, heatmaps, performance and console capture are all pinned off in code.
- Following another device's position no longer logs the skipped stretch as heard here, a stalled or errored player no longer re-saves a frozen position over the other device's progress, and a quick Play during a slow first open still lands on the other device's spot.
- Engaged time from a phone with its screen off is credited by how far the audio actually advanced, so ~10 minutes of locked-phone re-listening no longer logs as ~2 (asbplayer twin: the same media-anchored credit).
- When Android restarts the idle service worker, it asks the page for a fresh Drive token instead of answering the audio request with a 401 ("MEDIA_ELEMENT_ERROR: Format error"); a failed `<audio>` reloads in place at the same position — automatically once per 15 s, and on Play, lock-screen play and Retry.

## 0.76.0 — Japanese frequency bands

- Add Japanese Stats coverage bands, target-word scoring and simulation distributions using the attributed Leeds Internet Japanese Corpus lemma list.
- Re-band saved simulations against current frequency data and warm all shipped language bands before the cloud server accepts traffic.
- Clarify frequency-list and off-list UI copy, and synchronize the global release version with the asbplayer companion.

## 0.58.1 — Relevant Anki evidence

- Rank exact Anki targets ahead of subtitle phrases and broader examples when assessing a deliberate subtitle hover.
- Ignore one-character broad substring matches, deduplicate repeated study targets, and prefer stronger active review evidence.

## 0.58.0 — Immersion learning (feature test)

- Watch / Explore / Listen preferences, with quiet watching, explicit bookmarks and reversible dialogue reveal in the paired extension.
- Separate bookmarks, AI candidates and admitted reviews; optional automatic admission, daily budgets, duplicate learning-point checks, reversible archive, and independent FSRS sentence scheduling.
- Original-audio scene replay, familiar-show continuation, local/Drive source resolution, and honest connected-show discovery.
- Explicit strong-AI search over supplied recorded dialogue and optional scene-based output practice. Generated examples are labelled; unavailable providers leave saved learning state unchanged.
- Three-minute review sessions stop without clearing due work. Listening difficulty creates a separate candidate without modifying a vocabulary review.
