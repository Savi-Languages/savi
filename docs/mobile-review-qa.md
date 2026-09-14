# Mobile learning UI checks

Mobile compatibility is part of acceptance for changes to the learning UI. Extend
the browser scenario when adding a new control or state, run it, and inspect its
phone screenshots before calling the change ready. Passing the tests does not
replace looking at the rendered page.

## Run

```sh
pnpm install --frozen-lockfile
pnpm --filter @savi/web exec playwright install chromium webkit
pnpm test:mobile
```

For manual inspection, run `pnpm --filter @savi/web dev --host 127.0.0.1 --port 5194`
and open `http://127.0.0.1:5194/qa/`. The `?surface=import` and `?surface=targets`
variants show the importer and target-word list. These are development-only entry
points, absent from the normal production build.

Use `?ai=slow` to exercise the Generate AI details button and a simulated 15-second
AI request. Revealing an answer must not start generation; click the button first.

The fixture mounts the real shared AppShell and learning components with sample
API responses. It has no real account, captured media, AI access, or learner
history. Ratings and regeneration modify only sample state. The automated browser
blocks external requests. The screenshot is an explicitly labeled placeholder.

## Coverage and acceptance

Six viewport configurations: 320×740, 390×844 (WebKit), 412×915, 844×390 landscape,
768×1024 (WebKit), and 1280×900 desktop. Touch projects activate buttons with touch
events. Each also exercises larger text with a 20px root font.

- Episode selection, long titles, item counts, answer reveal, known-item removal,
  review-again feedback, skipping, added targets and completion.
- Tap-to-define, expanded word selection, screenshot layout, sentence readings,
  card-display preferences, editable teaching preferences and a locked full prompt.
- Word-lookup kanji meanings, readings, components and expandable RTK stories.
  Kanji stack on phones and use two columns on wider screens.
- Missing-audio feedback; this suite does not verify a real recording or playback.
- AI details are generated only on an explicit click, even after waiting on an
  open card. Generation and regeneration show a live loading status, clear it on completion,
  and respect reduced motion. Component tests also verify provider-error cleanup.
- Netflix profile/date/language/timezone/file controls, grouped records, expanded
  episode layouts, batch runtime estimates and filtering.
- Prepared target-word list and refresh. Catalog search and AI matching correctness
  require their separate functional/integration tests.
- No horizontal overflow; standalone touch controls and checkbox labels have
  44px hit areas. Inline dictionary words are exempt to preserve sentence spacing.
- Editable controls use at least 16px text on touch devices. Phone navigation
  remains separate from the scrolling review content.

The `mobile review (Chromium + WebKit)` job in `.github/workflows/test.yml` runs on
every pull request, main push, and manual test-workflow run. Screenshots and failure
traces are uploaded as `mobile-review-screenshots-and-traces` for seven days.
Repository branch protection is not configured by this change; the job must be
required there if merges should be blocked by it.

For future UI work, include the new view/state in these scenarios, inspect at least
one narrow phone screenshot and its desktop counterpart, and keep data-changing
QA isolated from the learner's records. Auth, syncing, capture and real audio still
need device/integration validation. Browser emulation is not a physical iPhone or
Android check (virtual keyboard, safe-area hardware and audio routing differ).

## Verified 2026-09-13

Found and fixed:

1. Netflix's intrinsic fieldset/file-input widths pushed the form off a 320px
   viewport. Form children now shrink within the available width.
2. Expanded Netflix rows use stacked episode/match fields on phones and retain
   table columns on larger screens. Phone lists use page scrolling.
3. Small review actions, disclosure controls, checkbox hit areas and the target
   list's Change episode action were enlarged for touch.
4. Review/prompt inputs have readable sizing; nested card padding is reduced at
   phone widths; Japanese lines and long titles wrap within the card.
5. Prompt regeneration and target-add buttons now use the defined accent-ink color
   instead of the nonexistent background token. Touch devices hide the S-key hint.

Evidence: `.test-runtime/mobile-review/before/`, `before-import/`, and `results/`.
The importer overflow and undersized controls failed the browser assertions before
the fixes. Afterward all **24 browser scenarios** passed, as did **33 focused UI
tests**, UI/web typechecks, and the production web build. Screenshots were inspected
from both Chromium and WebKit, with additional manual Codex-browser inspection of
the 390px review and the 320px expanded importer. No real learner ratings were sent.

Loading-state follow-up: all **30 browser scenarios** and **7 focused component
tests** passed. Phone and desktop loading screenshots were visually inspected;
the smallest phone exposed a cramped prompt disclosure label, which was fixed.

### Due-date regression

Episode sessions now include new items and scheduled items whose due time has
arrived. Saved future items remain listed in episode totals with the next review
time, but cannot start another session early. Regression coverage checks rating,
returning to the episode, sync, remount, elapsed due time, and stale refresh races.
All 18 focused session tests and 36 browser scenarios passed; phone and desktop
waiting-state screenshots were inspected. QA ratings use sample data only.
