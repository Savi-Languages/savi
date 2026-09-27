# Localized show grouping — 2026-09-27

## Scope and evidence

- Continuation of the reader/playback library repair on `codex/reader-playback-polish-077-integrated`; source `37faf6f5`, version 0.78.2.
- Installed 0.78.1 showed 20 cards: Tagusari split 8+2 and Black Forceps split 8+2. Live Drive metadata had Netflix episode capture IDs but no series `showId` on these rows. The split therefore survived normal sync.
- Exact catalog identities verified against primary sources: [TBS bilingual Tagusari catalog](https://www.tbscontents.com/en/program/tagusaribros), [TBS's Netflix link](https://www.tbs.co.jp/TAGUSARI_bros/) to [Netflix 82772069](https://www.netflix.com/jp/title/82772069), and Black Forceps at Netflix 81779950 in [English](https://www.netflix.com/hr-en/title/81779950) and [Japanese](https://www.netflix.com/jp/title/81779950).
- Added a small reviewed offline alias registry, restricted to Netflix capture identities. Explicit show IDs win; no fuzzy similarity, episode-number inference, translated-title guessing or runtime catalog calls. Unknown aliases remain separate until there is evidence to merge them.
- Also removed last-row-wins folder aliasing when multiple explicit IDs claim the same folder. Conflicting adaptations remain separate.
- This is presentation/grouping only: recordings, file paths, IDs, resume positions, downloads and stored Reading documents are not rewritten. Existing current-episode navigation resolves the new group from the episode identity.

## Verification

- Six of seven new regression cases failed before implementation. An additional flat YouTube namesake assertion exposed and prevented inferred Netflix IDs leaking into generic name matching.
- Focused grouping, library, Reading and continuous-playback tests: 55 passed.
- Clean committed snapshot: 958 shared-UI tests and 98 mobile tests passed; shared-UI typecheck and version consistency passed.
- Builds exclude the unrelated uncommitted Reader/Player dictionary refactor.
- Desktop backup: `/Users/khalifaibrahim/Projects/savi-rollout-backups/20260927-show-aliases-0782/Savi-0.78.1.app`; old executable SHA-256 `9589a20c88f5f57a47b665cf8df8923f41530e11072ac3d636aa9a9c3cf682a1`, verified identical to the installed pre-update bundle. No active captures before replacement.
- Native desktop release build and mobile TypeScript/Vite build passed. Installed the normal bundle at `/Applications/Savi.app` and confirmed that exact process path; `/v2/info` reports `37faf6f50`, version 0.78.2. Installed executable SHA-256: `352cde57db1b40f5458013b782fc1b42666c610f0150d60b6ab79c464b1c1f11`.
- Installed Re-listen now shows **18 cards instead of 20**, with one **Tagusari Bros. — 10** card and one **Black Forceps — 10** card. Grand Maison Tokyo remains at 11. Existing account and library data were preserved.
- Opened Tagusari in Re-listen: S01E01–S01E10 appear together. Opened Reading → Read from your shows: after the existing cached-first catalog refresh, Tagusari and Black Forceps each show 10; Tagusari's Reading list includes S01E01–S01E10 and preserves the existing episode 2 progress at 1%. Visually inspected the regular app and left Re-listen open, with existing audio paused.

## Delivery boundaries

- Physical Pixel check pending: ADB lists no connected devices. Mobile automated tests do not substitute for phone verification.
- No API/schema migrations, production deployment or merge. The extension has no grouping runtime change; its companion release version remains to be reconciled before a coordinated release.
