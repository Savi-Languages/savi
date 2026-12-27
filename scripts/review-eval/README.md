# Study behavior regression check

The eight ordinary Vitest tests in
`packages/ui/src/lib/studyContracts.test.ts` run with the UI suite. They
exercise playback, preferences, Unicode selection, timing and bookmark sync.
There is no production dependency or required CI step.

To compare reviewers on unseen changes or grade submitted probes, use
the [workflow trial guide](TRIALS.md). Keep the answer key out of the
review session.

Run the fast checks from the root with UI dependencies installed.

```sh
pnpm --filter @savi/ui exec vitest run studyContracts.test.ts
```

For a deeper review of those five modules, use an idle dedicated checkout.
Do not run test discovery, watch mode or typechecking in it during replay.

```sh
node scripts/review-eval/run.mjs --baseline
node scripts/review-eval/run.mjs
node scripts/review-eval/run.mjs --challenge
node scripts/review-eval/run.mjs --history
```

The baseline runs just the original adjacent test file for each module.
The other runs add the study tests. The challenge uses a second set of edits.
History separately reverses two behaviors from 1c50791b and 1dd3caa1.
These checks measure a targeted slice of the suite. Other tests elsewhere
may also detect a regression.

Each run creates uniquely named temporary TypeScript modules and tests
in the UI library directory. An isolated Vitest mock redirects imports.
The runner removes its own temporary files in a finally block. A hard
interruption can leave files prefixed with `replay-<uuid>`. Check the
specific run ID before any manual cleanup. Tracked product files stay intact.

Read the JSON array on stdout. For a row with `control: false`, a true
`old` or `added` means an existing or new test detected the edit. If both
are false, examine the surviving behavior and decide if it matters to users.
`failed` lists test names. Each module includes an unchanged run and one
equivalent edit as controls. A successful exit means measurement completed.
It does not require detecting every fault.

The runner rejects ambiguous edits, failing controls, missing cases and
reported timeouts. Inspect unexpected failures before crediting them. Vitest
transpiles the temporary variants and does not typecheck them. Run the normal
typecheck separately. When changing a seeded expression, update or retire
its edit and verify a minimal example that distinguishes the two behaviors.

On the initial integration snapshot `329e9746`, adjacent tests caught 7/27
development faults and 9/15 challenge faults. Six new tests reached 27/27
and 11/15. After inspecting survivors, eight new tests reached 27/27 and
15/15. Both sets are now known regressions. Reserve fresh cases to evaluate
future changes to a review workflow. The two historical behaviors went
from 1/2 to 2/2 after asserting word and range selection metadata.
