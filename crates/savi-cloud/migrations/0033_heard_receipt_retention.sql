-- Bounds maintenance scans for receipts older than the enforced retry window.
CREATE INDEX IF NOT EXISTS heard_receipts_created ON heard_event_receipts(created_at_ms);
