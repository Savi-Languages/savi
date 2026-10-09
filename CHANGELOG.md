# Changelog

## 0.76.4 — Survive a discarded tab; resume every episode

- Every screen has its own URL (`/relisten/show/<show>/episode/<id>`, `/stats/words`, …). When Chrome on Android discards a backgrounded tab and reloads it, the app reopens on the same screen instead of the home screen, and the phone's back gesture walks the app's own screens.
- Each re-listen episode remembers where you left it — locally first, then in the cloud (`playback_positions`, `GET`/`PUT /v2/playback-positions/{episodeKey}`, last-write-wins) — so opening it seeks there without auto-playing, on this device or another. Saved every 5 s while playing, on pause, and when the page is hidden, frozen or closed; finishing an episode resets it to the start.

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
