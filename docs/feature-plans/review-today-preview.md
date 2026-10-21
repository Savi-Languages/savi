# Additive Today review preview

User-approved scope: add shared cards and one Today queue alongside the existing
Flashcards, Review by episode, and immersion practice. Keep Anki separate and
preserve review history. Do not remove or replace the old review experiences.

## Implementation boundary

1. Existing behavior: vocabulary reviews are immutable word/sense/direction
   events sent through the offline outbox; episode items have independent
   schedules and idempotent actions. Both use the existing FSRS calculation.
2. Acceptance: Today is an additional menu entry; its shared card shows a focused
   prompt, revealed target answer, optional Savi details, and consistent grades.
   It combines priority vocabulary (including not-yet-due exploration) and due admitted episode items. Episode
   filtering changes selection only.
3. Minimal path: client adapters retain the original owner, IDs, sense, direction,
   and selection provenance. No schema migration, scheduler change, new endpoint,
   automatic admission, Anki request, or historical event rewrite.
4. Failure boundaries: fence asynchronous work by account/backend/language;
   deduplicate exact source identities only; keep unknown episode save outcomes
   on the same action ID and grade. Stop stale audio and hide listening/production
   answers. One failed source must not hide the available source.
5. Verification: pure queue tests; source-specific grade/retry/account tests;
   shared-card reveal/detail tests; narrow and desktop synthetic UI verification;
   exact-source desktop build and physical Android check when connected.

## Intentional first-slice limits

- Preserve each owner's scheduling and retry semantics. Do not merge memories
  across word and episode items without verified identity and migration work.
- Word grades use the existing durable outbox. Episode grades require server
  acknowledgement; do not imply that episode grading is available offline.
- No retroactive undo for acknowledged grades: the episode API cannot retract
  historical events. Skip/finish never records a grade.
- Savi details must not use the daemon's Anki card lookup. Rich details are
  optional, cannot redefine the graded sense, and cannot block grading.
- Existing entry points and their behavior remain intact for comparison.
- Comprehension uses one recall and separate sense grades. Matching targets
  across owners are deferred, not merged or graded twice. Again retains the
  vocabulary reviewer's spaced in-session retry.
- Library metadata reads in Today explicitly disable background preparation.
- Episode retry receipts include the original schedule; a newer schedule
  supersedes the retry. The learner can stop retrying explicitly without
  retracting any acknowledged history.

## Source and release

Start from `436436480ad33d660fc4af9cd9cbd115c8f50351`, verified as the installed
0.81.1 desktop source, in the single permanent checkout on
`codex/review-today-preview`. Preserve the preceding app bundle before local
installation. No production deployment or merge is part of this work.
This is an unreleased local preview on the installed version line; a release
version bump is deferred until a release is requested.

## Verification

- 103 focused tests across the Today adapters/cards/session and existing
  vocabulary session, outbox, episode readiness, and library boundaries.
- TypeScript checks passed for shared UI, web, and mobile. Web production build
  passed. Browser scenarios passed at 320px, desktop, and iPhone-sized WebKit:
  reveal/details, source-specific grades, lost-reply retries, missing listening
  audio, and no horizontal overflow. Synthetic accounts only.
- Actual `claude-opus-5-5` reviewed the implementation and verified the fixes.
  Confirmed issues addressed: ambiguous multi-sense prompts, answer priming
  across owners, outbox refresh ordering, durable episode retry recovery,
  changed-schedule confirmations, and grouped relearning repeats.
- Native audio was checked against the existing bridge's absolute timeline and
  `loadedmetadata`/`playing` events. Physical phone verification is deferred at
  the user's request, not substituted with a browser viewport.
- The episode preflight detects schedules already changed elsewhere. A
  simultaneous cross-device change between GET and PUT still needs a future
  server-side revision precondition; this preview does not change that API.
- The installed-app check exposed a slow-source loading barrier. Today now
  publishes each available source immediately; recording metadata can finish
  in the background. Starting a session freezes its items while other sources
  continue loading.
- Vocabulary requests use the selected batch size rather than prefetching 100;
  the existing endpoint may generate missing glosses sequentially, so excess
  prefetching can hit its request deadline.

## Local desktop delivery

- Installed normal `/Applications/Savi.app`, version 0.81.1, feature source
  `7cd2ab9440ee79358e103e327b3389c2f0fad858`. Running `/v2/info` confirmed
  `7cd2ab9440ee`, built 2026-10-20T19:12:03Z.
- The final bundle was locally ad-hoc signed and passed deep/strict signature
  verification. Installed executable SHA-256:
  `c4192f8784ce5fe4b3399acac8f68a47559a8ff6d819f3bc710c4e25603c42dd`.
- Original app preserved under
  `~/Library/Application Support/Savi App Backups/20261020-120500-before-today/`.
  Application data, credentials, recordings, and review history were retained.
- Native checks: all four review menu entries; successful mixed episode and
  vocabulary batch; answer reveal; dictionary/kanji details; original audio
  entering playback; skip advances with zero reviewed. No personal test grades
  submitted. The final app was left on Today setup.
- Capture was idle before each restart. One permanent checkout remains.
  No PR opened, merge performed, or production deployment made.

## User-requested card refinements (20 October)

- Word cards now choose a resolvable recorded encounter from their saved
  contexts, constrained to the selected episode. A shared session sidecar cache
  supplies the show/episode header, full original sentence on the back, and
  original sentence clip together. Missing recordings are stated explicitly;
  no synthetic speech or invented provenance is substituted. Production hides
  sentence/audio until reveal.
- Remove from review replaces Skip. Vocabulary removal appends an idempotent
  marked-known action to the existing account outbox; episode removal uses its
  existing already-known action. Neither deletes reviews or invents a grade.
  Today filters canonical known buckets plus pending known writes in both
  directions and removes remaining sibling senses/repeats from the session.
  Listening removal affects only that listening item. A failed save retains
  its action ID and locks navigation until retried.
- The original three review modes remain unchanged, with direct navigation
  from Today. Switching ends the current session while retaining saved grades.
  Legacy Flashcards' production policy remains unchanged; the additional known
  filter belongs to Today during this additive preview.
- Validation includes original-sentence clip bounds, production reveal gating,
  account isolation, durable removal retries, reopened-queue exclusion, and
  legacy navigation. All 15 browser scenarios passed on desktop, small-phone,
  and iPhone WebKit. Phone hardware testing remains deferred by the user.
- Opus 5.5 reviewed this bounded change. Confirmed fixes: replenish batches
  containing known production words with up to three incremental requests
  (server cap 100), and allow stopping an uncertain removal without claiming
  it was undone. If the legacy endpoint still supplies too few eligible words,
  Today explicitly explains that more items may exist rather than claiming the
  learner has no remaining reviews. Server-side production exclusion can
  remove this sampling limit in a future merged backend change.
- Details use the same resolved encounter as the sentence. The reported
  missing episode knowledge notification was a false positive: the existing
  watchReviewRequest helper already emits it for already_known.

### Refinement delivery state

- Feature source `91a8e446f3867ba5c13c845cb62dc6d64954e53a` is committed and
  pushed. Focused tests passed (two CPU-contention timeouts passed on isolated
  rerun), UI/web/mobile typechecks passed, and all 15 browser checks passed
  again after review fixes.
- The normal desktop bundle built successfully and passed deep/strict signing
  verification. Its executable contains `91a8e446f386`; SHA-256 is
  `b0bdb50e0d109c5daa794f4c371776505e58027f2d05e6f00411e56928c2182c`.
- Both the prior app and the ready build are preserved under
  `~/Library/Application Support/Savi App Backups/20261020-212624-before-today-refinements/`.
  The new bundle is named `Ready-91a8e446f-Savi.app`.
- Installation and native verification are pending the user's choice about
  ending the active Today session. The current app is still running source
  `7cd2ab9440ee`; its last observed session had eight saved reviews. No
  production writes were made for QA, no learner data was deleted, and no
  merge or production deployment occurred. One permanent checkout remains.

## Today visual refinement (20 October)

- Rebuilt the setup screen around an actual available-card count and vocabulary /
  due-episode mix. Multi-sense meanings remain separate grade prompts but count
  as one initial recall card. Practice and batch size use keyboard-operable
  native radio groups, with the episode selector and a clear primary action.
- Original review modes remain visible as three navigation tiles. Detailed
  scheduling and offline explanations move into an optional disclosure; save
  failures and recovery actions remain prominent.
- Shared cards, session progress, and completion now use the same scoped Today
  styling. Source metadata wraps, text uses relative sizes, controls retain
  visible focus and 44px targets, and entry motion respects reduced motion.
- Scheduling, grading, removal, review history, and Anki behavior are unchanged
  by this visual refinement. UI typecheck and 16 focused component tests passed.
  All 18 browser checks passed across desktop, 320px, and iPhone WebKit, including
  keyboard choice changes and enlarged text. Screenshot review found no material
  layout or contrast defect. These use a synthetic account; native-shell
  verification follows installation. Phone hardware testing remains deferred.

### Visual refinement delivery state

- UI source `6c4cf7c33cfe` is committed and pushed; the release desktop build
  succeeded and its normal-identifier bundle passed deep/strict signing checks.
  Executable SHA-256:
  `3be5204e2809607194e916253218ed0458077a3363e44092079e4506cb799ecf`.
- Ready bundle, screenshots, and installation notes are preserved under
  `~/Library/Application Support/Savi App Backups/20261020-231818-today-design/`.
  Bundle name: `Ready-6c4cf7c33-Savi.app`. This supersedes the earlier ready build.
- The user remained in an Antihero episode review with its dictionary open, so
  the app was not restarted. Live `/v2/info` still reports `7cd2ab9440ee`; capture
  state is empty. Installation and native-shell verification remain pending a
  safe restart. Existing app data and the active review were not changed.
- No PR, merge, or production deployment. One permanent checkout remains.

## Episode study tools in Today (20 October)

- Revealed Japanese origin sentences reuse ReviewSentence for hover, keyboard,
  and tap lookup, including dictionary senses, kanji readings/components, and
  RTK stories. The target is highlighted by surface or lemma, including a
  conjugated form. Rich sentence reading retains ruby and target highlighting
  through the existing inert HTML renderer.
- Card display starts collapsed, with separate front/back choices persisted
  per account on this device under a Today-specific versioned key. Legacy
  display preferences are unchanged. Front sentence hints apply only to
  meaning recall; listening retains its audio requirement and production hides
  original Japanese/audio until reveal. The core prompt, answer, and grading
  controls cannot be hidden. Rich Japanese fields remain in More details,
  which also starts collapsed.
- Generate explanation with AI explicitly calls the existing authenticated
  cloud endpoint with enrich=true. Loading/reveal/preferences do not generate.
  Dictionary details survive failure, Retry is explicit, and responses from
  an old card/source/account are ignored. Collapsing More details preserves
  the loaded explanation. Cloud explanations retain the resolved source, term,
  and exact sentence identity. This path never calls Anki.
- Non-Japanese cards retain plain original sentences; unsupported Japanese
  dictionary/AI options are hidden. No scheduler, grade, removal, API contract,
  database, or legacy review changes. Exact session resume remains a separate
  unfinished feature; this change does not add it.
- Validation: 61 focused component/client tests passed across the final runs;
  21 browser checks passed on desktop, 320px, and iPhone WebKit. Inspected
  revealed cards and expanded settings at desktop and narrow widths. UI, web,
  and mobile typechecks passed. Browser tests use synthetic data; physical
  phone checks remain deferred by the user.
- claude-opus-5-5 independently reviewed the bounded implementation and found
  no material defects. Confirmed the cloud tokenize/dictionary routes exist,
  verified hover/kanji/highlight tests, and addressed the language-options
  concern with the non-Japanese guard and focused regression check.

### Native study-tool verification and phrase highlighting

- With the user's restart approval, installed source `bc992e58f185` in the
  regular `/Applications/Savi.app`; strict signing and live `/v2/info` verified
  the exact build. Prior app bundles remain in Savi App Backups.
- A zero-grade Today session on a real Trillion Game episode card confirmed
  interactive dictionary lookup, kanji components/readings/RTK stories, and
  successful explicit AI explanation generation. The explanation was saved
  by the existing cloud endpoint; no test grades or removals were submitted.
- Native QA exposed a presentation gap for targets carrying a kana reading
  suffix, such as `裏を取る（うらをとる）`. The display-only helper strips that
  suffix for highlighting, supports consecutive token/ruby phrases, preserves
  existing inflected server highlights, and rejects partial ruby-word matches.
  Original terms, source identities, saved explanations, and schedules remain
  unchanged. Focused tests cover suffixes, lemma forms, repeated phrases,
  reading preservation, and larger ruby words containing only a substring.

### Final local installation

- Installed and live-verified source `7e9a0b2299c9` in the regular Savi app.
  Release build passed, as did deep/strict signature verification. Executable
  SHA-256: `5753c80b5e04280ba257f87b239fff03413322d28406891d1771b0c4af9985c0`.
- All 25 directly affected tests passed with one worker, after the parallel run
  hit timing failures under severe machine load. UI typecheck passed. The full
  study browser scenario also passed on all three browser projects after the
  phrase-highlighting addition; the earlier 21-check browser run remains valid.
- In the installed native app, verified the phrase highlighted in both the
  interactive original sentence and ruby sentence reading. Reopened the saved
  AI explanation without generating again. The disabled Example sentences
  preference survived restart; restored it to enabled and confirmed its section
  returned. Card display and More details start collapsed.
- Verified original audio reached the Pause audio playback state. Finished the
  zero-grade test session, which disposed its playback, and returned to Today
  setup. No grades or known/removal actions were submitted during native QA.
  The one saved AI explanation is retained. Existing review modes remain visible.
- Prior bundles and the exact installed build are recoverable in
  `~/Library/Application Support/Savi App Backups/20261020-232651-today-study/`.
  Learner data, recordings and credentials were preserved. Phone hardware
  testing remains deferred. No PR, merge, or production deployment; exactly
  one permanent checkout remains. Subsequent documentation-only commits do not
  change the installed application source revision above.

## Remove Producing words from Today (21 October)

- At the user's request, Today now always loads understanding/comprehension
  practice. Removed the Practice selector and production-specific setup/display
  guidance, and changed the desktop options row to two columns. Episode filter,
  starting-card choices, mixed vocabulary/episode queue, and legacy modes remain.
- Production history, schedules, APIs, and shared-card support are preserved;
  this is a reversible Today entry-point change with no data migration.
- Updated existing component and browser expectations: 7 component tests passed,
  3 setup/keyboard/large-text browser checks passed (desktop, 320px, iPhone WebKit),
  and UI typecheck passed. Inspected desktop and enlarged-text narrow screenshots.
  Local app rebuild/installation follows; physical phone testing remains deferred.

- Local delivery completed after explicit restart approval: installed source
  `40c54e07091a` at `/Applications/Savi.app`; live `/v2/info`, process path,
  executable hash and strict signature checks agree. Native Today setup no
  longer has a Practice selector, and starting a session shows the Japanese
  target with Meaning recall. Finished the test session with zero grades or
  removals and returned to Today. All three original review modes remain visible.
- Installed executable SHA-256: `0fbf9b3a28dd41ddfcd2451ad93327a4d8967b1f7f3694d218b1729a39384d31`.
  Prior and ready bundles are preserved under
  `~/Library/Application Support/Savi App Backups/20261021-100235-today-understanding-only/`.
  One permanent checkout remains; no PR, merge, or production deployment.

## Today show and episode selection (21 October)

- Replaced the incomplete flat episode menu with Show → Episode selectors.
  The catalog starts from the full language-matching library (including legacy
  unknown-language entries and native saved copies), then supplements saved
  review sources. Show identities and aliases reuse the library's grouping;
  episode labels sort naturally by season/episode number. Authoritative library
  titles outrank stale saved-review labels; unmatched sources remain selectable.
- Selecting a show filters both owners to that show's episodes. Episode choices
  include recordings absent from the current batch. Changing shows resets the
  episode; refreshing or changing batch size retains the selection. A missing
  selected source remains empty instead of silently widening to all sources.
- Multiple recordings with the same season/episode number within a show share
  one episode choice; its filter includes all original capture IDs without
  merging schedules or histories. Explicit library-path contexts follow the
  current daemon recording, while durable capture/platform contexts retain
  their original recording identity. Markerless titles alone do not merge
  distinct recordings.
- Metadata loading disables the selectors without delaying an unfiltered
  review session. Source failures warn that the catalog may be incomplete.
  Vocabulary still filters the selected global batch: no oversized prefetch,
  new source-filter backend, schedule migration, or review-history rewrite.
  An empty scoped batch says “No matching review cards in this batch.”
- Reproduced the original library-only episode omission in a failing test,
  then passed all 46 affected composition/client/component tests, UI typecheck,
  and 24 Today browser checks across desktop, 320px, and iPhone WebKit. Inspected
  desktop and narrow-screen screenshots. A bounded read-only second review
  found the shared-path issue; its fix was independently rechecked.
- Local desktop build and installation pending below; physical phone testing
  remains deferred by the user. Existing review modes and removed Producing
  words entry-point behavior are preserved.
- Initial native QA exposed repeated S01E01 choices for Antihero's multiple
  recordings, prompting the display-only filter union above. All 25 affected
  pure/component tests, UI typecheck, and the three browser hierarchy checks
  passed after that refinement. The first desktop build also caught an ES
  target mismatch in the title fallback; using `pop()` fixed it and the release
  build passed. No browser-only validation is claimed as phone hardware QA.
- Final local delivery: source `de0988bf69fa` installed at `/Applications/Savi.app`.
  Strict signing verification, executable hash, live `/v2/info`, and running
  process path agree. Executable SHA-256:
  `c6a8d7194259dd9bd60cfffcf7bb7733f72ce557daf9b3872b87c0c2f15d8684`.
  Native QA confirmed grouped show names, ordered Antihero episode choices
  without duplicate recordings, and S01E02 producing 14 prompts. Started that
  filtered session, verified the first card's Antihero/S01E02 origin, and
  finished with zero grades/removals. User approved closing the earlier active
  session before installation; capture state was empty at both replacements.
- Recoverable prior/intermediate/final bundles are under
  `~/Library/Application Support/Savi App Backups/20261021-101514-today-show-episode/`.
  Existing learner data, credentials, recordings, and histories were retained.
  One permanent checkout remains. Code pushed; no PR, merge, or production
  deployment. Phone hardware validation remains deferred.

## Remove Keep the language close (21 October)

- At the user's request, removed the Immersion Studio entry from the Review
  menu, Today setup, and Today's in-session navigation. Review now offers
  Today, Review by episode, and Flashcards. Today's two alternate modes fill
  a two-column row on desktop and stack on narrow screens.
- The removed screen provided recorded-scene listening, dialogue reveal,
  expression search, and optional AI response practice, not another scheduler.
  Shared immersion library/audio helpers and existing saved settings, bookmarks,
  review histories, and backend endpoints remain intact. No data migration.
- Updated the existing menu/component/browser checks. The menu expectation
  failed before implementation; all 10 affected component tests, UI typecheck,
  and 9 focused browser checks passed across desktop, 320px, and iPhone WebKit.
  Inspected desktop Today and narrow Review menu screenshots. A read-only
  dependency audit confirmed no other production entry point and identified
  shared helpers to retain. Local desktop installation follows below.
- Installed and verified source `cc8e61d57d52` in `/Applications/Savi.app`.
  Live `/v2/info`, process path, and deep/strict signature verification agree.
  Native Review shows exactly Today, Review by episode, and Flashcards; Today
  setup shows only the latter two alternate links. No grades or removals were
  submitted during QA. Installation occurred from idle setup with no capture.
- Executable SHA-256:
  `4c5ac1aaa106c773ddc3f4e90e9a036c01221b4211fe2cbf45a12309df1f6568`.
  Previous/final bundles and restore instructions are preserved in
  `~/Library/Application Support/Savi App Backups/20261021-102649-remove-immersion/`.
  Code pushed; one permanent checkout remains. No PR, merge, or production
  deployment. Physical phone validation remains deferred.

## Focused Today study page (21 October)

- Active review now begins with a compact prompt counter, thin progress bar,
  and Finish session control, immediately followed by the card. Setup title,
  Preview badge, tagline, alternate-mode navigation, and switching explanation
  stay outside the active session. Finishing returns to setup, where the two
  original modes remain available.
- Ordinary comprehension cards keep the origin, target, original audio,
  reveal, grading, optional details, display settings, and Remove from review.
  Removed redundant Meaning recall badges and repeated instructions; listening
  and multiple-meaning prompts retain the guidance needed for their task.
- Routine save confirmations remain available to assistive technology without
  shifting the next card. Save failures, uncertain receipts, retry controls,
  superseded schedules, and exit locks remain visible and unchanged. Advancing
  returns scroll and keyboard focus to the top of the new prompt.
- All 19 affected component tests, UI typecheck, and 24 Today browser checks
  passed across desktop, 320px, and iPhone WebKit. The browser checks verify
  card placement, reveal visibility, stable layout after grading, focus, and
  returning through Finish session to the original modes. Inspected front/back
  screenshots at desktop and narrow widths. A bounded read-only audit found no
  concrete issue with focus, retry, or scheduling preservation.
- Local normal-app build and delivery follow below. No schema, scheduling,
  history, backend, or Anki changes. Physical phone testing remains deferred.
- Installed source `48c7dacc8025` at `/Applications/Savi.app`. Live `/v2/info`,
  running process path, strict signature verification, and executable hash agree.
  Native QA confirmed the compact progress/card front, preserved show origin and
  original-audio control, answer and original sentence, and Finish returning to
  setup with the original modes. Zero grades/removals were submitted during QA.
  App replacement happened from idle setup with no capture.
- Executable SHA-256:
  `2f07597c8151344ba8291c9988d247dc24b1c2999b72931f37ed2a756ceff81e`.
  Prior/ready bundles, build metadata, and restoration instructions are under
  `~/Library/Application Support/Savi App Backups/20261021-103344-focused-review/`.
  Existing data and history are retained. Code pushed; one permanent checkout
  remains. No PR, merge, or production deployment. Phone hardware QA deferred.


## Shared Card display and Japanese definitions (21 October)

- Moved Card display into a collapsed Review settings section on the main Review
  page. Its existing account/device preferences now clearly apply to every Today
  vocabulary and episode card. Removed the repeated controls from individual
  cards. Existing choices are retained; original review modes retain their own
  settings while the Today preview remains additive.
- Added an opt-in Back option, “Word definition in Japanese,” defaulting off.
  It loads after reveal and never changes the original answer, selected sense,
  grade, schedule, or history. Empty coverage and retryable errors remain visible
  without blocking grading. Account changes and stale responses are guarded.
- Savi's existing dictionaries provide English glosses. Added a real Japanese
  Wiktionary dataset extracted by Kaikki/Wiktextract, attributed per entry under
  CC BY-SA 4.0. The pinned public source and reproducible importer produce
  127,944 indexed forms in 64 gzip shards (6,417,795 bytes). Native bundles include
  these assets; lookup needs no external dictionary query or backend release.
  Web clients still need the static asset available. Coverage is incomplete for
  some expressions; no AI fallback silently invents a definition.
- Display tests failed before relocation, then 32 relevant UI tests and typecheck
  passed. All 24 Today browser checks passed across desktop, 320px, and iPhone
  WebKit; screenshots checked the central settings and Japanese card backs.
  Five importer tests and two actual-asset loader tests pass. The bounded audit
  caught spelling restrictions lost across nested source senses and 【】 labels;
  failing regressions reproduced both, and the corrected importer/shards exclude
  診る/看る definitions from 見る and 換える child meanings from 変える.
- No schema, scheduling, Anki, history, or backend changes. Desktop delivery is
  recorded below after the normal app is built and checked. Physical phone
  testing remains deferred.
- Installed source `f0dfc93eec50` at `/Applications/Savi.app`. Live `/v2/info`,
  running process path, strict signature check, and executable SHA-256 agree:
  `88bbb72083e2aa300bc13ef421c0764e6be848fc6764e9b4417bc0680313d1a2`.
  Native QA confirmed the central collapsed settings, preserved prior options,
  no per-card controls, reveal-only Japanese definitions for Antihero's 退店,
  source attribution, and an honest missing-entry state for ～を食い物にする.
  The preference applied across both ungraded sessions. No grades, removals,
  or AI generation were submitted. Installation occurred from idle setup with
  empty capture state; all persistent app data was preserved.
- Prior/ready bundles and restoration instructions are in
  `~/Library/Application Support/Savi App Backups/20261021-104651-review-settings/`.
  The dataset/importer fix was independently verified against raw source and
  manifest-checked generated assets. Code pushed; no PR, merge, or production
  deployment. Phone hardware testing remains deferred.
- Restored the QA toggle to its default off and the source filter to All shows;
  left Review with Card display collapsed. One permanent checkout remains.


## Faster original audio in Today (21 October)

- The reported 情報 card from 99.9 Criminal Lawyer episode 8 exposed a slow
  retrieval path: Today resolved whole Drive recordings into blobs on each
  click instead of using the existing fragment index. That recording is not
  among the nine current local daemon episodes; the exact ten-second delay
  was user-reported, not a measured baseline in this change.
- Resolve episode and vocabulary origins through the session sidecar cache,
  prewarm only the visible card's short original clip, and retain four clips
  and sixteen recording indexes in bounded session memory. Keys include account,
  source, file identity, and audio revision. No whole-episode speculative fetch.
  Replay and concurrent requests reuse bytes; failed fetches remain retryable.
- Preserve native phone/offline playback and original-source fallback for older
  files, unavailable range access, and decoder errors. The fallback recording
  is retained for replay on the current card. No persistent cache or schedule,
  history, database, backend, or Anki changes.
- Cancellation prevents stale audio after leaving a card/account or timing out.
  Shared fetches survive moving between cards from the same episode. Playback
  retains relative MSE timestamps and exact sentence bounds; stop explicitly
  resets the button even when WebKit suppresses its queued pause event.
- 61 relevant unit/component tests and UI typecheck passed. Browser validation
  passed all 27 cases across desktop, 320px, and iPhone WebKit, including real
  AAC playback, automatic stop, no-network replay, and no grade writes. One
  initial WebKit run hit the overall 30-second test deadline under CPU load;
  the isolated rerun passed with a 60-second fixture/playback budget.
- An independent bounded audit identified range-error fallback and shared-fetch
  cancellation issues; both were reproduced and fixed, then independently
  verified with 22 focused tests. No additional finding. Physical phone testing
  remains deferred. Desktop delivery evidence follows after installation.
- Installed source `3836b9857e10` at `/Applications/Savi.app`. The live daemon
  build identity, process path, executable hash, and strict code signature agree.
  Build completed successfully under CPU contention; no other apps were paused.
- Native QA used the available 検出 vocabulary card from the same 99.9 Criminal
  Lawyer S01E08 recording; 情報 was not in the current filtered batch. Before
  replacement it still showed Loading at the 7.1-second observation. With the
  update, first playback was visible at 4.5 seconds; cached replay was already
  playing at the 0.64-second observation. These are UI observation bounds,
  not instrumented network timing or an exact benchmark of the reported card.
  Playback stopped at the sentence boundary, and Finish returned to setup.
- No grades, removals, or AI generation were submitted. Review still shows
  zero words reviewed today. Returned to the Review menu, with Card display
  collapsed and both original modes present. No active capture was interrupted.
- Executable SHA-256: `b78ebe190c08a75b93d260355607a5c9456275d289c863c9d2354537dd67a432`.
  Previous and ready bundles, build metadata, and restore instructions are at
  `~/Library/Application Support/Savi App Backups/20261021-110320-today-audio/`.
  Persistent app data is unchanged. Code pushed; no PR, merge, or production
  deployment. Physical phone QA remains deferred. One permanent checkout remains.

### Sentence meaning on Today card backs (2026-10-21)

- Evidence: Savi captures one original-language subtitle track. A read-only check
  of 16 local capture directories found no English companion track; ASB capture
  and hover upload serialize track 0. The Drive contract also exposes one subtitle
  asset. Existing cards cannot recover an official translated track from these
  saved assets. Khalifa authorized translating and caching the exact sentence as
  the fallback; capturing official companion tracks later is outside this change.
- Success criteria: every Today card back offers Sentence meaning, default on in
  the universal Card display setting. Episode cards use their saved lineText;
  vocabulary cards use the resolved original encounter sentence. Cards without a
  source sentence say so rather than substituting a word gloss. No request before
  reveal; meanings are clearly machine-labeled, plain text, and separate from the
  target definition. English source text is returned unchanged.
- Minimal path: reuse the existing translation API and account-scoped device
  ReadingStudyCache, including saved player translations. Exact source/target/text
  keys, bounded/deduplicated requests, fresh cache readers, and checks around async
  boundaries protect account changes. Cache survives reload; first use requires
  connectivity. Grading stays usable during loading/failure, with explicit retry.
- Blast radius: Today display and study-aid cache only. No schema/backend change,
  official-track claim, schedule/history mutation, legacy-mode change, or Anki
  integration. Cache-first generated meaning is feasible now; official subtitle
  alignment would require separately acquiring the correct edition's second track.
- Verification: three component regressions failed before integration and pass
  afterward. 38 focused tests passed, then the independent audit reproduced a
  synchronous sign-out initialization error; the async wrapper regression now
  passes (5 helper tests total). UI typecheck passed. Browser scenarios passed in
  desktop Chromium, narrow Chromium, and WebKit: 25 initially passed; two WebKit
  cases were interrupted by Vite reload during the helper edit and passed in an
  isolated rerun. Coverage includes reveal-only requests, full-sentence input,
  failure/retry without grading lock, persisted cache reuse with zero requests
  after reload, default setting and opt-out, and no horizontal overflow.
- Native delivery and physical-device boundaries will be recorded after the build.
- Independent follow-up verified the sign-out fix with all five helper tests; no
  remaining issue in the bounded audit.
- Built and installed source `2068303dd859` at `/Applications/Savi.app` (native
  compilation 2m31s). Strict code-sign verification, executable source marker,
  hash, live `/v2/info`, and process path all agree. Executable SHA-256:
  `76cd5c99c7dd9aca3c93f84a6cd2955a986a50171c82293951c198c8c939ae69`.
- Native check: Card display showed Sentence meaning enabled by default. A real
  Trillion Game S01E10 card for ～を食い物にする revealed its full original sentence
  国民の税金を食い物に太り続けている and the separate English meaning, labeled Machine
  translation of the original sentence. First reveal showed loading followed by
  text with grading available. A new session on the same ungraded card displayed
  the saved meaning by the first observation after reveal. Browser tests supply
  the explicit zero-network and reload evidence; native QA did not change global
  connectivity. The sentence/translation layout was visually checked after scroll.
- No real grade or removal was submitted. Returned to Review with zero words
  reviewed today, Card display collapsed, and both original modes available.
  No capture was interrupted. Persistent history, credentials, and recordings
  were preserved; only the app bundle and requested study-aid cache changed.
- Recovery bundles and metadata:
  `~/Library/Application Support/Savi App Backups/20261021-113327-today-sentence-meaning/`.
  Code pushed to the existing feature branch. No merge or production deployment.
  Physical phone QA remains deferred at Khalifa's request. One permanent checkout.
