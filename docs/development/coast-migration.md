# Coast migration for Soak

Coast is the design language. Soak is the visible product name. Keep Savi
package names, storage keys, account IDs, URL schemes and wire formats stable.
Changing any of those calls for its own compatibility plan.

## Start here

Try the web fixture at `/qa/reading.html?shows&library`. The shared app
shell has Home, Library, Review, Stats and Settings. The root URL opens
`/home`. Existing Library and Reader URLs still work. Home uses the current
language and account's reading summaries. Its illustration is a shared
fallback. Image and title open the same Reader. Back follows the stored
entry page. Saved under Stats groups passage bookmarks by book and links
to episode review. It does not list individual saved words or phrases yet.

Appearance and flashcard button count are local device preferences.
Simple grading exposes ratings 1 and 3. The four-button preference also
allows 2 and 4. Both use the existing scheduler. Keep answer visibility
and shortcut eligibility in sync with the rendered buttons.

| Decision | Owner |
| --- | --- |
| Semantic palette, motion, touch size, radii | [tokens.css](../../packages/ui/src/coast/tokens.css) |
| Keyboard, selection semantics and appearance | [ChoiceGroup](../../packages/ui/src/coast/ChoiceGroup.tsx) and [its CSS](../../packages/ui/src/coast/choice.css) |
| Show language and shelf selection | [LibraryHeader](../../packages/ui/src/views/LibraryHeader.tsx) |
| Word drill-down, history and back label | [StatsPage](../../packages/ui/src/views/StatsPage.tsx) |
| URLs, restoration, carrying opaque show IDs | [navigation](../../packages/ui/src/lib/navigation.ts) and [AppShell](../../packages/ui/src/views/AppShell.tsx) |
| Service effects, sync and durable records | Existing feature modules in `packages/ui/src/lib` and host adapters |

The shared control accepts a value, labels and a callback. It never chooses a
route. A filter uses a labelled group with pressed buttons. Reselecting Shows
while viewing all languages must preserve `/reading/shows`. A navigation
section uses a named landmark and current destination. Changing sections
replaces history. Opening Browse all words pushes an entry. The word-list
screen hides the switch until Back. These are separate public contracts.

Using one route-aware tab bar would couple a valid all-languages URL to a
two-value shelf model. Keep that mapping with the caller. Editing only the
two CSS blocks would leave future screens to reimplement the semantics.

## Adding a control or feature

1. Find both a caller and a second reader of the same state. Name the action,
   expected effect after back/restart, and one existing action to preserve.
   Run that compatibility case against the current implementation.
2. Start with the closest real control. For a filter in a view, use

   ```tsx
   <ChoiceGroup
     kind="filter"
     label="Library"
     options={[
       { value: "shows", label: "Shows" },
       { value: "books", label: "Books" },
     ]}
     value={books ? "books" : "shows"}
     onChange={selectShelf}
   />
   ```

   `selectShelf` is a view callback. Keep access checks, side effects and
   recording ownership outside the primitive. Keep icon-only player actions
   named. Use visible action text for choices that materially change learning.
3. Put shared presentation in `packages/ui/src/coast`. Use `.coast-*`
   classes and `--coast-*` variables. A feature wrapper owns surrounding
   layout. Edit shared appearance in the component stylesheet. Add a new
   semantic role to both palettes when a real state needs it. The host
   retains its current dark chrome. Scope a complete light surface with
   `data-coast="light"`. Portals need the same theme at their mount point.
   Keep existing Tailwind and legacy layers intact during rollout. Inherit
   host typography until the licensed font and Japanese fallbacks are
   packaged for every offline host.
4. Exercise the control through its accessible name and user outcome. Cover
   disabled or absent states where applicable, keyboard and touch, long
   Japanese text, 320 px, enlarged text, dark/light, reduced motion and
   forced colors. Keep fixture data synthetic. Check the component after
   changing a single token. A deliberate break should fail the focused test.
5. Retire the previous style, duplicated action, or migration switch when
   the replacement passes. Keep old deep links operational. Keep unrelated
   bug fixes and schema changes in separate commits.

## Delivery order

The HTML designs show states and transitions. Port them into React. Keep their
fake auth, canned Japanese content and local demo stores out of product builds.
Ship small vertical journeys using existing backends. Demote unsupported mock
actions until a provider, error state and recovery path exist.

| Order | Work and test that must survive |
| --- | --- |
| 0. Foundation | Land this change against the integration line that has Library and mobile. Compare current main before porting. Confirm branch dependencies for Reading sync, word cards and paged Review. |
| 1. Account and shell | Keep web, Tauri and Capacitor on the same `@savi/ui` entry. `AuthGate` owns signed-in routes. Only a bundled story and local lookup work in sample mode. Block review, writes and private reads even on a direct URL or Back. Never ship an auth bypass. Confirm sign-out clears private state. |
| 2. Home and Library | Add a Home route to the route union and shell. Test links restored from history. Shows first, Books second. Show opens its episode list from the start. Home art, title, play and episode row resolve one content ID and one player with a Read / Listen switch. Preserve established reading anchors and audio positions independently. Explicitly move to the other position. Return to the same list, language and scroll. Keep episode tools and studio in options. |
| 3. Reader and study | `ReaderView`, `PlayerView`, `EpisodeTranscriptRow`, `WordStudyDialog`, `DictionaryMeanings` and `OfflineKanjiDetails`. Tap a word in either mode. Show senses and readings inline, cap the phone sheet near 80% of usable height and keep actions reachable. Distinguish Save, Mark as learning, and I know this. Test offline, interrupted playback and duplicate taps. |
| 4. Review | Preserve `ReviewEpisodeShelf` paging and `ReviewView` deferred writes. Show → episode → due items. Reuse the same answer and details for all entry points. Word, reading, English and kanji on the answer. Details holds examples and Ask a follow-up. The design proposes Forgot = 1 and Remembered = 3. Verify intervals and retention with the scheduler owner before changing the visible scale or shortcuts. Read historical 1–4 events. Exercise undo, offline retry and last-card flush. |
| 5. Stats and Saved | Extend `StatsTab`, parsing, paths, restoration and mobile back handling together. Time, Vocabulary and Saved. Vocabulary reflects knowledge. Saved reflects an explicit bookmark. A known word can be saved. Use account and language scoped IDs. Confirm no duplicate rows after reconnect and no cross-account recents. |
| 6. Remaining surfaces | Port discovery, imports, practice, transcripts, permissions, recovery and settings by capability. Preserve native consent and local media paths, web offline storage, desktop daemon availability and server error handling. Keep Anki import in Settings if supported. Remove outbound Anki actions and shortcuts across all clients. Plan a safe resolution for pending exports instead of silently losing them. |
| 7. Browser and companion | In `Savi-Languages/asbplayer`, consume a versioned copy of the approved role values only through a tested distribution step. Keep selectors and fonts isolated from the host page. No cross-repo React import. Test popup, side panel, site overlay, fullscreen, settings and standalone player. |

### Extension agreement

Give Soak its own control beside CC. Primary is the study track. Translation
is optional. Prefer creator captions, make origin visible and require an
explicit choice for auto-translation. Store language preferences separately
from temporary video track IDs. A missing preference defaults to On pause.
Keep Always and Off. Preserve the chosen second language while Off. Never
silently change the account learning language when changing a video's tracks.

Keep track selection in `video-data-sync-controller.ts` and `track-select.ts`.
Render in `subtitle-controller.ts`. Match translated cues by time. On hover,
pause once, reveal the reading, and emphasize a confident phrase match.
Otherwise use a short gloss in line two. Keep both lines clear of controls.
Resume only if Soak paused a still-current video and the user has not since
paused, sought or changed videos. Clear obsolete requests on navigation.
Save the primary word with its original cue, time and available translation
once through the existing account-scoped learning path. Test missing captions,
a stale response, a repeated click, and a signed-out save.

## Evidence for a change

Run from the allocated Savi worktree with installed workspace dependencies.

```sh
pnpm --filter @savi/ui typecheck
pnpm --filter @savi/ui exec vitest run src/coast src/views/SectionNavigation.test.tsx src/lib/navigation.test.ts src/views/VocabularyStats.test.tsx
pnpm --filter @savi/web exec playwright test coast.spec.ts reading-library-state.spec.ts
```

Set a unique `SAVI_QA_PORT` on a shared machine. Chromium is needed for
Playwright. Use the closest existing QA fixture and keep screenshots private.
Record the exact test selection, expected and actual outcomes, remaining
device checks and how to revert the change. A green browser check does not
verify a phone audio interruption, a daemon restart or a real website.

[Primitive contract tests](../../packages/ui/src/coast/contract.test.ts) inspect
the Coast directory for raw hex/functional colors, unknown CSS roles, static
imports and palette contrast. These are focused checks. They cannot prove
product semantics, detect every styling escape or approve an entire screen.
[View tests](../../packages/ui/src/views/SectionNavigation.test.tsx) exercise
history and [browser tests](../../apps/web/qa/coast/coast.spec.ts) exercise keyboard
focus and live navigation. Run them while implementing. The standard UI test
command discovers the contract automatically. Repository CI timing is
separate from this local feedback.

## Visual regression

Run `pnpm test:visual` with the Playwright Chromium and WebKit builds installed.
The same spec runs under `pnpm test:mobile`. Use a unique `SAVI_QA_PORT`.
For local inspection set `SOAK_VISUAL_EVIDENCE=1` to retain passing captures.
Failures save actual, expected and highlighted differences under the private
`.test-runtime/mobile-review/results/` folder.

The [reference](../../apps/web/qa/coast-reference.ts) freezes the appearance of
the switches from Soak Coast Studio, December 2026. In Studio open
`?review#android/shows`, then `books`, `stats`, `vocabulary` and `saved` in both
themes. The pill radius, 4 px inset, 2 px gap, label sizes, colors and shadow
come from those rendered controls. The app keeps its host fonts and a 48 px
minimum button height. Learning time can wrap within its button on a narrow
phone. Saved is the third Stats action. The test exercises each theme on
the switch itself and compares only that region.

The [browser test](../../apps/web/qa/coast.visual.spec.ts) drives the real views
with synthetic data. It renders the independent reference at the same location
in the same browser to keep system font rasterization comparable. Compare
a change with Studio before editing the reference. Include the affected state,
reason and safe evidence in review. A new screen needs its own design state
and a reproducible fixture. Keep interaction checks for focus and routing.

## Rollback

Older clients ignore `soak.appearance` and `soak.review.grades`. They fall
back to Library for Home and to learning time for Saved. Keep persisted
ratings, bookmarks and offline queues intact when reverting presentation.
Test a return to the older client with a pending queue before removing
recovery code.

## Five-screen visual pilot

Open `/qa/coast-five.html?review#home` on the web dev server. The other entries are
`#shows`, `#reader`, `#answer` and `#stats`. These views use the shared React
components in `packages/ui/src/coast/studio`. The preview adapter supplies
the Japanese data in `apps/web/qa/coast-five.json`. The review query selects
the original illustrated covers, Discover shortcut, plain mnemonic and
the three historical light-mode text opacities in `coast-pilot.css`.
The unmodified Studio previews run separate contrast tests in both themes.
Omit the query to exercise current defaults including the shared kanji
card. Keep the fixture and simulated Android bars out of production.

The reference PNGs in `apps/web/qa/studio-android` came from the approved
Soak Coast Studio HTML with `?review#android/home` and the corresponding
four screen IDs. Capture the device element at 412 by 892, light mode,
reduced motion, Windows Chromium. Never refresh the references from the
React output. The test compares every pixel and allows a channel difference
of seven only inside the lower 30-pixel corners of the rounded frame.

On Windows run
`pnpm --filter @savi/web exec playwright test coast-five.spec.ts --project=desktop`.
The desktop project provides the Windows Chromium rasterizer. The app frame
it captures is Android. This check covers visual fidelity of five initial
states. Check navigation, live data, audio, progress and grading separately
before switching a route to these components.
