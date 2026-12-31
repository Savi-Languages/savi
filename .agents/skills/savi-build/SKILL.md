---
name: savi-build
description: "Implement or fix behavior in Savi’s shared UI, clients, storage adapters or services. Use for a feature or bug with an observable caller."
---

# Build one observable behavior at a time

Apply the [structure rules](../../../AGENTS.md) to every change, including
delegated work. Reuse the existing widget and state owner. Run
`pnpm review:structure` and `pnpm lint:architecture`. Explain retained
risks and identify requests that still need independent approval.

Combine Matt Pocock’s vertical TDD loop with pstack’s test quality checks, Superpowers debugging and Addy Osmani’s migration discipline. Respect the workspace and scope the task gives you.

- Start at the public action and trace the result. For a bug, reproduce it, compare a working neighbor and locate the first divergence. Form one falsifiable explanation. If the feedback loop itself is failing, isolate that first.
- Pick one high-risk behavior. Add a failing regression where the caller can see it. Run it on the old implementation and check the reason. Then implement only enough to make that behavior pass. Repeat through the next boundary. When the real path is too expensive, document the gap and exercise the closest valid substitute.
- Keep real shared logic in the test. Substitute only an external boundary such as the network, clock, native file API or service. Assert the actual request and its effect, including fields that must be absent. Use inputs independent of the code under test. A matching reader and writer can share the same error. When upgrading, replay earlier outputs and cold-start the real reader.
- If two operations can overlap, use controlled promises and choose a hostile completion order. Check both the final visible state and what a later reader observes. If a step fails, verify the retry and a healthy neighbor. Preserve an earlier regression unless a changed requirement supersedes it. Explain any changed expectation.
- Once green, remove duplicate policy and simplify ownership. Check that changing an internal helper would leave the tests useful, while deleting an essential effect would fail them. Rerun relevant commands after the final edit. State the precise scope exercised and any gap.

For a visible change or PR, proceed to a local proof of the working feature. Do not infer product behavior from a build or a mock alone.

## Compatibility

Pair the reproduction with one already-passing example from a different caller or state. Rerun the same pair after the last edit. For Vitest, use the repair command in docs/development/repair.md from the repository root. State whether incomplete input may be staged, published, or neither when the distinction matters.

## Persistence

When data survives a session, test the public caller after warm reuse. Change an input behind a successful read, retry after an interrupted operation, then reopen from the durable copy. Assert which bytes survived, not just the return value. Count repeated large reads as well as writes on the healthy path. When requirements evolve, preserve the old failing trace and change only a demonstrably obsolete expectation.
