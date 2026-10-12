# Review #79 completion and egress acceptance

Base: release stack through #72 (8f55317a). Feature branch: codex/review-knowledge.
No production migration, import, deployment or feature activation is authorized outside the merged workflow.

## Acceptance checklist

- [ ] Integrate release stack; register every migration and preserve pool/instance limits.
- [ ] One-time cutover fences cached Anki; Known/Learn/Undo invalidates coverage across instances.
- [ ] Automatically enqueue saved desktop/cloud/Reading content with consent, revision fences and bounded retries.
- [ ] Recover source conflicts without resurrecting deleted or newer content.
- [ ] Offline knowledge decisions converge on reconnect without repeating imports.
- [ ] Bounded learner profile, idle worker polling, source snapshots and UI refresh traffic.
- [ ] Fresh PostgreSQL migrations and end-to-end worker/hover/knowledge/retry tests.
- [ ] Real provider evaluation; accurately report optional fallback availability.
- [ ] Normal desktop installation and physical Pixel verification, retaining user data.
- [ ] Independent Opus 5.5 review, final CI, focused PR routing and release runbook.

## Verification design

Warm-cache cutover and sibling-instance mutations must refresh labels without full event replay.
Worker profile retrieval must return a fixed-size sample, never the full baseline per sentence.
Repeated opening, polling and restarting must not download transcript/history payloads unnecessarily.
Queue caps and rate limits must produce visible recoverable states. Source tombstones must defeat stale uploads.
Preparation never creates practice without interest, and Known must suppress all matching contexts.
Production baseline import and historical reconciliation happen only after user merge and deployment.
