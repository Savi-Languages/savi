# Compare review workflows on the same changes

Use Node 24. These scripts need no external packages. They read four local
UI source files. Everything the reviewer sees is local and may be private.
The planted changes are disposable exercise data. Keep them out of the app.

## Run a comparison

1. Pick one change to the workflow. Record the model, reasoning effort,
   skill version, allowed tools and time budget before starting. Keep the
   task, checkout, grading rules and computing environment fixed.
2. From the root of a dedicated checkout, verify the key, then generate a
   directory for each fresh reviewer. Use new paths outside the checkout.
   Keep graders, past reports and other reviewers' files out of context.

```sh
node --test scripts/review-eval/packets.test.mjs
node scripts/review-eval/packets.mjs <new-directory>
```

3. Give each reviewer their own snapshots and the brief below. For an
   ordinary review use their normal instructions. For a skill run, provide
   a pinned copy of the skill in addition to the same brief. Use an
   independent context each time. Reverse or shuffle assignment order on
   the repeat. Keep the reviewer's report and any probes. Include a copy
   of `probe-runner.mjs` if they want to run the probes themselves.
4. Independently check which concrete introduced issues each reviewer
   found, without the workflow labels. Count duplicate symptoms once.
   Keep unsupported findings, unrelated recommendations, and problems
   already present on the base in separate columns.
5. After inspecting the submitted JavaScript, replay only trusted probes.
   The grader runs local code with your permissions. There is no sandbox.
   Grade from the same commit you used to generate the snapshots.

```sh
node scripts/review-eval/grade-probes.mjs <path-to-probes.mjs>
```

6. Compare the number of supported findings, reproduced defects, false
   alarms, and minutes per run. Report every attempt including failures.
   Compare paired reviews to two ordinary reviews when considering the
   added cost of a second pass. A process wins only if its extra findings
   or time savings justify its false alarms and reviewer effort.

## Copyable brief

> Review the four changes in before and after independently. Preserve
> public behavior. Report only introduced correctness problems. Give the
> changed location, smallest triggering action or input and observable
> impact. A change can be correct. Separate style or standards feedback.
> Offline readers can edit repeatedly before upload. The service ignores
> writes older than the previous timestamp. Device rows can come in any
> order and clocks may tie. Selections use Unicode code points, offsets
> use UTF-16. Tokens concatenate to the source and can repeat. A partial
> token is a range. Sidecar starts are sorted and ties are possible.
> You can submit executable public examples as probes.mjs.

Example probe file, with ordinary values that both snapshots should handle.

```js
export default function probes({ test, assert, nextLineStart }) {
  test("advance from the first line", () => {
    const lines = [{ startMs: 0 }, { startMs: 500 }];
    assert.equal(nextLineStart(lines, 0), 500);
  });
}
```

Use unique test names, one concern per test, and fresh data. The runner
injects Node strict assert and the named exports from all four modules.
The reviewer can run the file on either snapshot with Node.

```sh
node probe-runner.mjs before probes.mjs
node probe-runner.mjs after probes.mjs
```

## Interpret results

The grader repeats the unmodified baseline, runs the combined proposal
and replays each change to behavior in isolation. Broken baselines and
timeouts are invalid. A hit requires a failure on the proposal and on
the isolated variant. An assertion can detect multiple issues. Review
the actual failures to confirm the explanation matches the cause.
Infrastructure failures must be resolved before comparing workflows.
Exit zero from the grader indicates successful measurement.

This is a regression exercise once the answer key is known. Replace
saturated tasks with an unseen real fix, preserve tests for unaffected
behavior and include clean changes. Before using a new case, demonstrate
that the old behavior fails the check and the corrected behavior passes.
Do not use this score as a merge gate or as a prediction of defect rates.
