# Changelog

## 0.76.4 — Bounded retry-safe listening

- Atomically deduplicate listening uploads with immutable event IDs and bounded receipt retention.
- Reject native retry uploads on older servers through a receipt-required route, preserving queued activity through rollout and rollback.
