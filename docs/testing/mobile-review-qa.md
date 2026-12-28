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

The [full browser job](../../.github/workflows/test.yml) runs on pushes to
`main` and manual dispatch. Its screenshot and trace artifact is
`mobile-review-screenshots-and-traces` and expires after seven days.
Check the [CI guide](../development/ci-cd.md) for PR coverage.

For future UI work, include the new view/state in these scenarios, inspect at least
one narrow phone screenshot and its desktop counterpart, and keep data-changing
QA isolated from the learner's records. Auth, syncing, capture and real audio still
need device/integration validation. Browser emulation is not a physical iPhone or
Android check (virtual keyboard, safe-area hardware and audio routing differ).
