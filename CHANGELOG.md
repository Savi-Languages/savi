# Changelog

## 0.82.0 — English reading companions

- Retain authored platform English alongside future Japanese captures and prefer aligned English for Today sentence meanings. Contextual machine translation remains a labeled, cached fallback.
- Add an English transcript reader to every episode, with bounded page-by-page translation for older recordings. Preserve English across recapture, rebuild, and Drive merge-back without changing review history.

## 0.81.0

- Prepare Japanese reviews in the background, using a one-time Savi vocabulary baseline and synchronized Known/Learn/Undo decisions. Preserve bounded database reads and playback caching.

## 0.80.1 — Persistent playback and bounded study refresh

- Keep playback alive across navigation, account-settings recovery, and library metadata refreshes. Native Retry reloads a failed engine even when its URL is unchanged.
- Replace recurring full transcript analysis with conditional coverage refresh, bounded caches, and retry cooldowns.
- Preserve Android listening and word encounters while the WebView is suspended, using account-scoped local journals and strict receipt-gated uploads. Before backend receipt support arrives, encounters stay local for up to 30 days.
- Retain deterministic sentence replay, translation error recovery, native successor playback, and sleep deadlines. iOS background learning parity is not claimed.
- See docs/egress-final-readiness-2026-10-11.md for tests, source identities, consent approval and release order.

## 0.80.0

- Add account-scoped vocabulary coverage refreshes with reusable term keys,
  bounded label caching, explicit cross-instance revalidation, and Reading
  status parity. No periodic transcript refresh is required by this contract.
- Preserve source snapshot and egress controls from #85. This backend release
  does not enable normal mobile native uploads; receipt support remains #87.


## 0.79.0 — Native mobile and offline study

- Refuse normal mobile builds with missing public account/API configuration before packaging, instead of installing an app that cannot sign in. Explicit isolated QA builds remain supported.
- Add native iOS and Android apps with account-scoped offline study, local transcription, system media playback, and durable recovery across app restarts.
- Bring captured shows into Reading with resumable transcripts, verified original audio, neighboring-episode continuation, and transcript cloud sync that stays off by default.
- Add native recording, downloadable speech models, offline dictionary and Anki evidence/import flows without uploading private source collections.
- Keep sentence pauses and replay boundaries from advancing early, and use known recording duration when a media container omits it.

## 0.78.0 — Immersive reading and sentence study

- Add an account-owned Reading library with text, PDF, subtitle/JSON, and original-audio imports; synced progress, bookmarks, archive, chapter navigation, and independent reading and listening positions.
- Add an immersive Japanese reader with hiragana furigana, offline JMdict definitions, RTK kanji stories, sentence translation, known-word tracking, and direct vocabulary/review actions without implicit learning events.
- Add sentence and passage playback, speed and loop controls, intensive listening, alignment recovery, local Whisper transcription, optional stable-ts alignment, Drive audio, and clear unavailable-audio states.
- Add durable Reading exports for Anki and JSON, including original sentence audio where available, plus retryable sync and export queues.
- Add Spotify song/podcast review source links and explicit untimed-text cards, shared with the Spotify Web extension adapter. Untimed text never pretends to have exact line audio. Existing knowledge, schedules, and manual AI details remain shared across devices.

## 0.77.0 — Re-listen sleep timer

- Choose 5, 15, 30, 45, 60, or 90 minutes from the moon button beside the re-listen playback controls. See the remaining time, restart with a different duration, or cancel without pausing.
- Expiry pauses the episode using the existing playback path and saves your place. The timer counts elapsed time, including pauses, and clears when the episode ends or the player closes.
- Expose an optional native deadline hook; #61 provides the native adapter.
- Check deadlines on media events and page restoration as well as browser timers. A fully suspended browser may delay pausing until it delivers an event again; physical-device lock-screen behavior still needs device testing.
## 0.76.5 — Account settings and Drive recovery

- Retry unavailable account settings automatically and with a Retry now button, keeping capture and sync gated until the account is verified.
- Keep account-switch responses from restoring another account's settings and retry partially failed preference loads.
- Show bounded Drive failure details without Google's free-text response, preserve failed recordings locally, and continue trying other recordings.
- Retain the full Drive episode identities and UTF-8 metadata limits already on main.

## 0.76.4 — Bounded retry-safe listening

- Atomically deduplicate listening uploads with immutable event IDs and bounded receipt retention.
- Reject native retry uploads on older servers through a receipt-required route, preserving queued activity through rollout and rollback.

## 0.76.0 — Japanese frequency bands

- Add Japanese Stats coverage bands, target-word scoring and simulation distributions using the attributed Leeds Internet Japanese Corpus lemma list.
- Re-band saved simulations against current frequency data and warm all shipped language bands before the cloud server accepts traffic.
- Clarify frequency-list and off-list UI copy, and synchronize the global release version with the asbplayer companion.

## 0.75.2 — Android reading playback

- Keep sentence pauses and replay boundaries from triggering an early next-episode transition.
- Use the known recording duration for captured audio whose container omits it, keeping the reader seek bar consistent with Android media controls.

## 0.75.1 — Native show-reading fixes

- Keep saved mobile recordings available in Reading after Drive disconnects.
- Preserve the saved audio timestamp while the original audio loads.
- Supply reader title and passage timing to native playback controls.

## 0.75.0 — Read from your shows

- Browse saved shows and episodes directly from Reading; turn original subtitle tracks into readable, resumable transcripts.
- Show a passage preview in Continue reading, preserve progress locally during slow sync, and continue to the next available episode.
- Link verified original audio, distinguish partial recordings, and explicitly save episode audio offline.
- Add backward-compatible episode provenance and reading recency; retain local documents until the server supports episode sync.

## 0.74.0 — Re-listen sleep timer

- Add a moon button with 5–90 minute presets, a remaining-time display, restart and cancel actions to the re-listen player.
- Keep counting during pauses; save the playback position on expiry; clear the timer when the episode ends or closes.
- Forward deadlines to the native audio adapter so the Android/iOS audio engine can pause independently of WebView timers. Browser playback also checks deadlines on media and page-resume events.
- Include a seven-minute isolated audio fixture for real-device sleep-timer checks in the separate QA app (`?sleepTimerQA=1`).
- Recover Android playback at the saved position when the system retires the paused audio service after a timer expires.

## 0.73.0

- Add an iOS broadcast extension for explicitly approved, local device-audio recordings, with numbered parts, account isolation, recoverable interruptions and local transcript review. Physical-device capture acceptance requires App Group provisioning.
- Stop iOS capture before Savi playback or speech, revoke consent even when a full disk prevents control-file updates, and reject incomplete recording files during review.

## 0.72.1

- Name Stats sources from the current local, synced and downloaded library on every device, and refresh labels as that library changes. Correct the unavailable frequency-chart message.

## 0.72.0

- Continue Android device recording for up to four hours in numbered ten-minute parts, preserving audio buffers across file boundaries and completed parts after interruption. Review each part locally before saving a transcript.

## 0.71.1

- Remove a native episode’s saved files and index when its Drive deletion succeeds. Keep the local download available if Drive deletion fails, and prevent late deletions from crossing accounts.

## 0.71.0

- Keep downloaded mobile recordings visible and playable after disabling Drive sync or disconnecting. Preserve their transcripts and synced recaps in account-specific storage.
- Offer Download & disconnect on iOS and Android, verify native files against Drive checksums, and keep the connection available when the inventory or a download fails.

## 0.70.0

- Add Small, Medium and Large Turbo native speech models alongside Tiny, with explicit quantization labels, separate verified caches and immutable downloads.
- Check available memory and storage before local transcription; report resource shortages without silently switching models.

## 0.69.0

- Import full Anki collection exports on iOS, preview their original evidence date and confirm before analyzing study text and syncing compact evidence. Read both modern and legacy packages locally without changing cards or uploading the collection.
- Keep Reading dialogs open when the native file chooser is cancelled.

## 0.68.0

- Refresh Japanese Anki study evidence directly from AnkiDroid after explicit access, preserving card contents and scheduling. Analyze cleaned study text and sync bounded evidence through existing cloud services.
- Preserve account isolation during refresh and display the newer server snapshot when an older upload is ignored.
- Show Reading kanji and mnemonics immediately, and recover expired alignment jobs using their saved source.

## 0.67.0

- Record permitted device playback on Android 10+ with explicit system consent, foreground Stop controls, bounded private audio and account isolation. Review local transcripts in separate resumable drafts.
- Add direct Reading replay and sleep-timer menus, and show whether each book has on-device audio, a Drive link, missing audio or text only.

## 0.66.0

- Select exact characters or phrases across Reading tokens, with precise occurrence highlighting and the separate native Anki deck export flow.
- Keep Reader dialog content inset on small screens.
- Correct the native iOS minimum to 16.4 to match the bundled speech engine.

## 0.65.0

- Bring the complete optional Japanese offline dictionary to native Reading, with verified installation, removal, and longer-expression lookup across adjacent tokens.
- Preserve an exact-token lookup action and original word timings when a complete expression is available.

## 0.64.0

- Transcribe imported audio on iOS and Android using native Whisper, with a verified downloadable multilingual model, foreground cancellation and account guards.
- Review and edit generated passages before explicitly saving a Reading book; preserve unfinished corrections locally.
- Include persistent Reading study aids and precise original word audio in native builds.

## 0.63.0

- Export Reading cards as native Anki deck files, including dictionary meanings, source context and optional original audio. Preserve duplicate identity and keep file preparation distinct from confirmed Anki import.
- Show cloud-synced Anki knowledge on phones without a local daemon.
- Fix Android file sharing for Anki packages by supplying the correct MIME type.

## 0.62.0

- Extend native iOS/Android study with synced-transcript furigana, knowledge colors, dictionary taps, durable flagging, synthesis and local recap audio assembly. Episode analysis uses the shared desktop analyzer through an authenticated, read-only cloud route; that new route needs its own rollout.
- Add explicit revision-aware offline downloads and removal, native sentence controls and media metadata, installed-voice speech, native SRS audio clips, touch replay, and system document sharing for Reading exports.
- Integrate the continuous Reading layout, intensive-mode audio boundaries, selectable unanalyzed text and export failure recovery. Surface consent restore errors with retry and preserve account boundaries throughout caches.

## 0.58.1 — Relevant Anki evidence

- Rank exact Anki targets ahead of subtitle phrases and broader examples when assessing a deliberate subtitle hover.
- Ignore one-character broad substring matches, deduplicate repeated study targets, and prefer stronger active review evidence.

## 0.58.0 — Immersion learning (feature test)

- Watch / Explore / Listen preferences, with quiet watching, explicit bookmarks and reversible dialogue reveal in the paired extension.
- Separate bookmarks, AI candidates and admitted reviews; optional automatic admission, daily budgets, duplicate learning-point checks, reversible archive, and independent FSRS sentence scheduling.
- Original-audio scene replay, familiar-show continuation, local/Drive source resolution, and honest connected-show discovery.
- Explicit strong-AI search over supplied recorded dialogue and optional scene-based output practice. Generated examples are labelled; unavailable providers leave saved learning state unchanged.
- Three-minute review sessions stop without clearing due work. Listening difficulty creates a separate candidate without modifying a vocabulary review.
