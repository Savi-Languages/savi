# Changelog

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
