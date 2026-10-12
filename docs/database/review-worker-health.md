# review_worker_health

Migration 0029. One singleton row containing monotonic `seen_at_ms`. Worker heartbeat writes the oldest loop-start time among all five local lanes. Five minutes without advance is stalled. Multiple instances share this timestamp; it proves fleet progress, not health of each deployment revision. Production deployment must also check the revision and logs. No user data or transcript is stored.
