# review_baseline_imports

Migration 0026. Account primary key and import timestamp, inserted in the same transaction as the vocabulary baseline. Makes the one-time cutover idempotent; the marker is authoritative even if background processing is paused. It rejects later Anki snapshots.
