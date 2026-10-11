# Changelog

## 0.78.2

- Group legacy Netflix recordings for Tagusari Bros. / 田鎖ブラザーズ and Black Forceps / ブラックペアン under their verified series identities, across Re-listen, Reading and episode navigation. Matching is offline, exact and source-scoped; stored files, recording IDs and progress are unchanged.
- Keep ambiguous legacy folders separate when multiple explicit show identities share the same name instead of selecting whichever identity appeared last.

## 0.78.1 — Recover stalled settings and sync

- Retry failed account-settings loads automatically with capped backoff and on reconnect, focus, or credential refresh. Reload sync preferences before retrying consent verification so a failed boot does not leave uploads disabled.
- Keep consent required until a valid response arrives, cancel recovery on account changes/sign-out, and leave accepted playback sessions mounted during token refresh.
- Replace the unstyled settings-error line with a compact recovery card, visible retry/sign-out buttons, and a clear explanation that sync is paused while local recordings remain on the device.
- Fit Japanese display metadata within Drive's UTF-8 key-plus-value limit, distinguish permanent Drive failures from real rate limits, and continue syncing other recordings when one fails.

## 0.78.0 — Android media resumption

- Let Android discover and resume the last local episode after the player service exits, without opening the app first. Restore saved position and speed without automatic playback on boot.
- Preserve resumable episodes across sleep-timer pauses; clear system resumption on explicit dismissal or sign-out, and keep temporary word previews out of the recent episode slot.
- Adopt system-resumed audio when the app reopens without rewinding, and checkpoint the native clock again after a pause settles.
- Let inactive foreground playback retire after ten minutes. Android controls media-card visibility; missing cached audio requires reopening the episode in Savi.

## 0.77.8 — Evidence-aware Reader colors

- Keep grammar-only dictionary compounds such as ました neutral, and stop treating missing knowledge evidence as proof that a word is new.
- Use one Anki + Savi evidence classifier for books and captured-show reading after the cloud update; preserve lookup, timestamps, and account isolation.
- Include Japanese answer-side evidence from English-front Anki cards without inferring mastery of every word in a sentence.
- Announce learning status to screen readers, distinguish seen words without color alone, and keep passage translations readable at every Reader text size.
- Persist Android's exact account-scoped episode position in the native playback service, so a sleep-timer pause survives service retirement and cold launch instead of falling back to an older WebView checkpoint.
- Refresh saved episode metadata without restarting playback, keep the displayed total at or beyond the transcript and live clock, and label the cross-show Re-listen queue explicitly.
- Warm enabled Reader translations in the background, prioritize visible passages, and reuse the account-scoped device cache without repeatedly reopening its full translation index.
- Paint cached Reading libraries before cloud refresh and share one show-library refresh loop across the app shell, Re-listen, Review, Media, and Stats.
## 0.77.11 — Stage native background word accounting

- Add an Android timed-cue counter, private SQLite heard-event outbox, account-scoped copy-before-ack sync, and successor cue preloading in the isolated QA app.
- Suppress foreground word events only after the native player confirms cue ownership. Preserve genuine replays while excluding seeks and stalled playback.
- Regular-app enablement remains gated on deployed receipt support and installed-source reconciliation; this is not a production rollout.

## 0.77.10 — Retry-safe listening encounters

- Add optional stable heard-event IDs and account-scoped receipts committed atomically with token encounters, including empty results. Preserve distinct listens and legacy clients; reject conflicting ID reuse.
- Reuse durable offline queue IDs after lost responses. Keep receipts private and test concurrency, rollback, analyzer changes and account isolation against disposable local Postgres.
- This does not enable native background word encounters, repair historical duplicates, or deploy the backend. Regular 0.79.0 app reconciliation and ASB version coordination remain release gates.

## 0.77.9 — Recover translation errors and Android listening time

- Show sentence-translation loading, a recoverable error, and an explicit Retry action in the shared word dialog. Ignore late results after preference/account changes and preserve offline cache behavior.
- Record Android Re-listen playing-time sessions in an account-scoped native journal, then reconcile immutable IDs through the existing offline queue after the WebView returns.
- Keep background word encounters, native measured-WPM fields, iOS accounting, and regular-app delivery explicitly pending; this is not full learning-stat parity.

## 0.77.8 — Persistent playback and Reader polish

- Reconcile shared Reading/Re-listen dictionaries, default-on sentence translations, localized show aliases, resumable Android controls, native auto-next, and sleep deadlines across episode handoff.
- Reject stale sentence-end events, keep transient replay teardown from stopping the native service, and restrict saved-position reads to the selected account.
- Review limitation: playback and saved positions continue natively, but encounter/engagement accounting during a frozen WebView remains a landing blocker.
- Keep the current episode, queue, progress, and auto-advance alive across navigation, app restarts, desktop/mobile handoffs, Android background playback, and lock-screen controls.
- Make current-, previous-, half-speed, and dictionary sentence replay deterministic without allowing a sentence boundary to end or switch the episode.
- Preserve Reader audio in account-scoped native storage, suspend the episode while Reader audio owns the player, and restore the same episode and exact position when Reading closes.
- Keep the full-screen player, mini-player, Reader toolbar, and bottom navigation above native gesture areas without overlapping each other.
- Use compact passage and word-study controls with full touch targets, inline furigana, visible English translations, active-line feedback, and neighboring episode navigation.
- Add evidence-aware Reader word colors, a color key, and a mark-known action that updates every matching occurrence immediately.
- Share one account-isolated Anki and Savi evidence classifier between books and captured-show reading while keeping grammar-only compounds neutral.
- Announce learning status to assistive technology, use accessible contrast, and distinguish statuses without relying on color alone.

## 0.77.2 — Native mobile and offline study

- Refuse normal mobile builds with missing public account/API configuration before packaging, instead of installing an app that cannot sign in. Explicit isolated QA builds remain supported.
- Add native iOS and Android apps with account-scoped offline study, local transcription, system media playback, and durable recovery across app restarts.
- Bring captured shows into Reading with resumable transcripts, verified original audio, neighboring-episode continuation, and transcript cloud sync that stays off by default.
- Add native recording, downloadable speech models, offline dictionary and Anki evidence/import flows without uploading private source collections.
- Keep sentence pauses and replay boundaries from advancing early, and use known recording duration when a media container omits it.

## 0.77.1 — Immersive reading and sentence study

- Add an account-owned Reading library with text, PDF, subtitle/JSON, and original-audio imports; synced progress, bookmarks, archive, chapter navigation, and independent reading and listening positions.
- Add an immersive Japanese reader with hiragana furigana, offline JMdict definitions, RTK kanji stories, sentence translation, known-word tracking, and direct vocabulary/review actions without implicit learning events.
- Add sentence and passage playback, speed and loop controls, intensive listening, alignment recovery, local Whisper transcription, optional stable-ts alignment, Drive audio, and clear unavailable-audio states.
- Add durable Reading exports for Anki and JSON, including original sentence audio where available, plus retryable sync and export queues.
- Add Spotify song/podcast review source links and explicit untimed-text cards, shared with the Spotify Web extension adapter. Untimed text never pretends to have exact line audio. Existing knowledge, schedules, and manual AI details remain shared across devices.

## 0.77.0 — Re-listen sleep timer

- Choose 5, 15, 30, 45, 60, or 90 minutes from the moon button beside the re-listen playback controls. See the remaining time, restart with a different duration, or cancel without pausing.
- Expiry pauses the episode using the existing playback path and saves your place. The timer counts elapsed time, including pauses, and clears when the episode ends or the player closes.
- Native mobile playback adapters receive the same deadline, including cancellation and cleanup, so their native audio engines can stop while the WebView is suspended.
- Check deadlines on media events and page restoration as well as browser timers. A fully suspended browser may delay pausing until it delivers an event again; physical-device lock-screen behavior still needs device testing.
## 0.80.0

- Add account-scoped vocabulary coverage refreshes with reusable term keys,
  bounded label caching, explicit cross-instance revalidation, and Reading
  status parity. No periodic transcript refresh is required by this contract.
- Preserve source snapshot and egress controls from #85. This backend release
  does not enable normal mobile native uploads; receipt support remains #87.


## 0.76.4 — Bounded retry-safe listening

- Atomically deduplicate listening uploads with immutable event IDs and bounded receipt retention.
- Reject native retry uploads on older servers through a receipt-required route, preserving queued activity through rollout and rollback.

## 0.76.1 — Account settings and Drive recovery

- Retry unavailable account settings automatically and with a Retry now button, keeping capture and sync gated until the account is verified.
- Keep account-switch responses from restoring another account's settings and retry partially failed preference loads.
- Show bounded Drive failure details without Google's free-text response, preserve failed recordings locally, and continue trying other recordings.
- Retain the full Drive episode identities and UTF-8 metadata limits already on main.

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

- Extend native iOS/Android study with synced-transcript furigana, knowledge colors,
  dictionary taps, durable flagging, synthesis and local recap audio assembly.
  Episode analysis uses the shared desktop analyzer through an authenticated,
  read-only cloud route; that new route needs its own rollout.
- Add explicit revision-aware offline downloads and removal, native sentence
  controls and media metadata, installed-voice speech, native SRS audio clips,
  touch replay, and system document sharing for Reading exports.
- Integrate the continuous Reading layout, intensive-mode audio boundaries,
  selectable unanalyzed text and export failure recovery. Surface consent
  restore errors with retry and preserve account boundaries throughout caches.


## 0.60.0

- Add Spotify song/podcast review source links and explicit untimed-text cards, shared with the Spotify Web extension adapter. Untimed text never pretends to have exact line audio. Existing knowledge, schedules, and manual AI details remain shared across devices.

## 0.77.0 — Knowledge-aware review preparation (draft)

- Prepare saved Japanese transcripts in the native background loop without opening Review.
- Separate inferred familiarity from confirmed vocabulary; keep uncertain words optional and allow explicit Learn and Undo known.
- Commit knowledge corrections and shared word events together, preserve historical schedules during identity reconciliation, and report full preparation counts.
- Add an opt-in Brainbase receipt/polling adapter with fenced recovery and strict output validation. Live API and device acceptance remain gated.

## 0.76.0 — Japanese frequency bands

- Add Japanese Stats coverage bands, target-word scoring and simulation distributions using the attributed Leeds Internet Japanese Corpus lemma list.
- Re-band saved simulations against current frequency data and warm all shipped language bands before the cloud server accepts traffic.
- Clarify frequency-list and off-list UI copy, and synchronize the global release version with the asbplayer companion.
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
