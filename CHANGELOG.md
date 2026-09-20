# Changelog

## 0.77.0 — Re-listen sleep timer

- Choose 5, 15, 30, 45, 60, or 90 minutes from the moon button beside the re-listen playback controls. See the remaining time, restart with a different duration, or cancel without pausing.
- Expiry pauses the episode using the existing playback path and saves your place. The timer counts elapsed time, including pauses, and clears when the episode ends or the player closes.
- Native mobile playback adapters receive the same deadline, including cancellation and cleanup, so their native audio engines can stop while the WebView is suspended.
- Check deadlines on media events and page restoration as well as browser timers. A fully suspended browser may delay pausing until it delivers an event again; physical-device lock-screen behavior still needs device testing.

## 0.76.0 — Japanese frequency bands

- Choose 5, 15, 30, 45, 60, or 90 minutes from the moon button beside the re-listen playback controls. See the remaining time, restart with a different duration, or cancel without pausing.
- Expiry pauses the episode using the existing playback path and saves your place. The timer counts elapsed time, including pauses, and clears when the episode ends or the player closes.
- Expose an optional native deadline hook for mobile playback adapters, including cancellation and cleanup. The adapter itself is delivered in #61.
- Check deadlines on media events and page restoration as well as browser timers. A fully suspended browser may delay pausing until it delivers an event again; physical-device lock-screen behavior still needs device testing.

## 0.58.1 — Relevant Anki evidence

- Rank exact Anki targets ahead of subtitle phrases and broader examples when assessing a deliberate subtitle hover.
- Ignore one-character broad substring matches, deduplicate repeated study targets, and prefer stronger active review evidence.

## 0.58.0 — Immersion learning (feature test)

- Watch / Explore / Listen preferences, with quiet watching, explicit bookmarks and reversible dialogue reveal in the paired extension.
- Separate bookmarks, AI candidates and admitted reviews; optional automatic admission, daily budgets, duplicate learning-point checks, reversible archive, and independent FSRS sentence scheduling.
- Original-audio scene replay, familiar-show continuation, local/Drive source resolution, and honest connected-show discovery.
- Explicit strong-AI search over supplied recorded dialogue and optional scene-based output practice. Generated examples are labelled; unavailable providers leave saved learning state unchanged.
- Three-minute review sessions stop without clearing due work. Listening difficulty creates a separate candidate without modifying a vocabulary review.
