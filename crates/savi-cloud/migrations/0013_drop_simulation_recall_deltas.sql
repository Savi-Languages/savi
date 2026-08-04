-- Rollback of the short-lived recall-delta headline (added v0.37.0, removed
-- v0.37.2 — founder call, 2026-07-31). The counterfactual-net matured-word
-- count already prices re-watch reinforcement correctly (a threshold crossing
-- is worth the same whichever rung it starts from), and the displacement the
-- new metric was built to expose measured ~2% of the headline on real data —
-- not worth a second scoring rule drifting ~5% below the count the
-- distribution panel shows.
--
-- This file REPLACES the original 0013 (which ADDed these columns): fresh
-- databases never create them, and databases that booted a v0.37.0/0.37.1
-- cloud drop them here. Renaming a past migration is safe in this repo —
-- migrations are idempotent and re-applied in full every boot; there is no
-- applied-version table to confuse (see the 0006/0007 renumbering note).
ALTER TABLE show_simulations DROP COLUMN IF EXISTS new_per_hour;
ALTER TABLE show_simulations DROP COLUMN IF EXISTS reinforced_per_hour;
