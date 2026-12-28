# Repository tools

Run the commands from the repository root. The root of `scripts/` holds
entry points for the workspace manager, CI, development and releases. Keep
paths used by external tools stable. Use a subject folder for new helpers
and keep each test beside the code it exercises.

| Area | Purpose |
| --- | --- |
| [checks](checks/) | Architecture, documentation, comments and line endings |
| [format](format/) | Source wrapping and template integrity |
| [data](data/) | Build dictionary and language data, extract Anki targets |
| [reading](reading/) | Align text with audio |
| [review-eval](review-eval/) | Prepare baselines and evaluate Review behavior |
| [benchmarks](benchmarks/) | Measure snapshot reads against a controlled dataset |
| [development](development/) | Run the local test service |
| [operations](operations/) | Set up logging and TLS for a deployment |

`pnpm test:scripts` discovers Node tests recursively. For a Python suite
use `python -m unittest discover -s scripts/review-eval`, substituting the
owning folder. Check the [development guide](../docs/development/ci-cd.md)
before changing a CI entry point.

Platform-specific tooling belongs with its owner. See [mobile](../apps/mobile/scripts/),
[web QA](../apps/web/README.md) and [extension](../apps/extension/scripts/).
