-- Re-watch fix (2026-07-30, founder-approved): the headline gain figure
-- becomes the net expected-recall delta vs the counterfactual, split into
-- New (lemmas with no prior card) and Reinforced (ladder lemmas advanced or
-- preserved — including the review-dilution displacement cost), per runtime
-- hour. NULL on rows simulated before this migration — clients fall back to
-- gain_per_hour until the show is re-run.
ALTER TABLE show_simulations ADD COLUMN IF NOT EXISTS new_per_hour DOUBLE PRECISION;
ALTER TABLE show_simulations ADD COLUMN IF NOT EXISTS reinforced_per_hour DOUBLE PRECISION;
