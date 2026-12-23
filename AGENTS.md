# Working in Savi

Follow [the development guide](CLAUDE.md) and [PR checks](docs/ci-cd.md#pr-checks).
Keep package and storage identifiers compatible across hosts.
Run `pnpm lint:architecture` when changing dependencies and
`pnpm typecheck` for TypeScript. Keep shared code independent of host SDKs.

- If you're unsure whether a new comment adds value, leave it out.
  Explain surprising constraints. Remove commented-out implementations.
- For a repair, reproduce the reported behavior before editing, identify
  its owner and a passing compatibility case, and verify both afterward.
  Document the commands, results and gaps.
- Before asking for review, verify the latest commit, record a synthetic
  app journey, check the recording and complete the PR template. Protect
  private data. Get independent approval after the latest push.
