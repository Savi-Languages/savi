# Repairing Savi behavior

Start with [the workspace rules](../../AGENTS.md). The three steps below work with the normal test tools in any Savi component. No skill, approval step or new CI service is required.

## 1. Name the behavior and its owner

Use the ticket and the target's callers to complete this short statement before editing the implementation. Include it in the working notes or PR when useful.

> When the learner does ___, ___ currently happens. The intended result is ___. The rule belongs to ___. Keep ___ working for ___. The other platform shares ___ but differs in ___.

For example, an ordinary mobile package must reject an API override the installed app would ignore. A configured ordinary build must still succeed. The browser normally uses the same-origin proxy. It must not inherit the mobile URL just because a developer configured mobile.

Search for the setting, exported function or type in the checkout from its root.

```sh
pnpm repair context apps/mobile/src/buildConfig.ts VITE_SAVI_API_URL
pnpm repair context packages/ui/src/lib/episodeDisplay.ts showOf
```

Open the relevant locations. Follow at least one other consumer for a shared change. Trace aliases, defaults and indirect readers manually. The command groups first hits in tracked source, tests, Vite configs, host READMEs and workflows. It prints paths and line numbers, keeping configuration values out of the listing. A missing hit cannot prove isolation. `Target` identifies the requested area. `Reference only` means to verify each rule before sharing it. Native bridges, shared libraries, hosts and deployment settings can have different owners.

## 2. Reproduce the fault and preserve a working example

Use one regression that fails for the reported reason and one existing or new example that passes. Prefer a different caller, identity, lifecycle state or platform. Use synthetic data and isolated local resources. For example, distinguish a deliberate rewind to zero from a temporary zero while audio loads.

For a Vitest file under an app or package's `src`, use unique, case-sensitive fragments of two full test names. Here is the pair from the mobile override repair.

```sh
pnpm repair before apps/mobile/src/buildConfig.test.ts "rejects a cloud override" "accepts configured ordinary"
```

This historical bug is already fixed. On a healthy checkout the command should **reject a new baseline** because both examples pass. For a current bug, run the corresponding pair before changing the implementation. The runner executes the entire file. It requires a single assertion failure in the named reproduction and a passing neighbor. Read the assertion and verify it demonstrates the intended symptom. A timeout, missing dependency, ambiguous selector, skipped neighbor or unrelated failure needs investigation.

Apply the fix. Repeat with the printed baseline value as the last argument.

```sh
pnpm repair after apps/mobile/src/buildConfig.test.ts "rejects a cloud override" "accepts configured ordinary" BASELINE
```

Both examples and the file must pass. The fingerprint covers the relative test path, contents and matched names. It detects accidental test changes. It cannot attest the implementation revision, setup code or other dependencies. If a test needs correction, re-establish the baseline safely before claiming a before/after result. Run the underlying suite directly for full failure details.

For Rust, native tests, Playwright, Node scripts or cases spanning files, run the corresponding focused commands on both versions and record the same two observations. A new feature may have no failing baseline. Record the previously working behavior and add coverage for the new one. For a fault that cannot safely be reproduced, state the gap and use the closest safe example.

## 3. Check the final change

Rerun the same pair on the final edit and the relevant wider suite per [CLAUDE.md](../../CLAUDE.md). Check one additional input the implementation did not use as an example. For visible changes run the feature locally. Keep evidence private and free of learner data, credentials and recordings. Include a safe evidence reference when available.

In the handoff, name the tested revision or working changes, command, failing observation, repaired observation, preserved behavior and any unverified platforms. Keep regression examples in the owning suite so the next agent can run them.

## Optional Codex skills

- [`$savi-design`](../../.agents/skills/savi-design/SKILL.md) compares boundaries when identity, persistence or multiple clients are involved.
- [`$savi-build`](../../.agents/skills/savi-build/SKILL.md) works through a public regression, a small implementation and a local proof.

Both are explicit-only. Neither is needed to run the commands. The repair workflow does not replace the existing Savi PR readiness checks.
