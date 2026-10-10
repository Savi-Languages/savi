# Changelog

## 0.79.0 — Immersion extension redesign

- Coordinate the global Savi release identity with the redesigned browser-extension immersion controls.
- Keep the extension redesign separate from the target-mining contract release so each can ship and roll back independently.

## 0.78.0 — Credential-safe target mining

- Keep target eligibility checks in the authenticated extension while the local daemon receives only the eligibility decision.
- Preserve distinct review evidence when a bookmark and hover originate from the same subtitle line.
- Document LAN-token and owner-JWT authentication for retryable local target mining.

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
