# Soak

Read @AGENTS.md before writing. Both agents use the same workspace,
verification and review process. Start at [the docs index](docs/README.md)
and [the engineering guide](docs/development/engineering.md). Check current
code before relying on historical plans. Keep the Claude permission settings
intact. Use dedicated tools and allowed command forms. Respect prompts.
Apply the structure rules in AGENTS.md to all edits and delegated work.
Run `pnpm review:structure` and report retained risks and requests for
independent review. Use the same checks and limits as other contributors.

## Product decisions

- Ground learning decisions in evidence. Preserve learner autonomy, feedback
  and ease of returning to study. Avoid points, badges, leaderboards and
  claims of effortless learning. Choose analyzers per language.
- Use Soak in new product copy. Keep existing Savi identifiers compatible.
  Reuse shared controls and review the [Coast migration](docs/development/coast-migration.md)
  before adding a control. Screens own routing, data and side effects.
- Confirm API or schema changes with the developer before starting. Obtain
  founder approval before reversing an architecture or privacy decision.

## Boundaries that need human review

- Keep ambient audio local and transcription on device. Preserve separate
  consent for capture, transcript import and optional library sync. Do not
  ship personal capture experiments. Never use real recordings for evidence.
- Protect account boundaries and keep credentials out of distributed clients.
  Review new data flows even when all automated checks pass.
- Report a specific cause to the learner. Keep private diagnostics local.
  Explain intentional recovery and avoid comments that narrate the code.
- Choose the release increment by user impact. Review actual behavior,
  references, evidence and test coverage before requesting approval.
