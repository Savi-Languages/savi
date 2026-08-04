-- SV-23: record HOW a reviewed card was chosen.
--
-- Every rating before this migration was produced by a card the scheduler
-- selected using urgency computed from the very memory state we want to
-- validate. That closed loop makes the log unable to answer "is the model
-- right?" — if it wrongly believes a class of words is known it stops asking
-- about them, so it never collects the evidence that would prove it wrong.
--
-- 10% of each session is now drawn uniformly instead (savi_core::review::
-- EXPLORATION_SHARE), and this column is what makes those ratings findable
-- afterwards. Selection provenance is a FACT ABOUT WHAT HAPPENED, so it belongs
-- in the append-only log rather than being recomputed from a hash — a
-- recomputation would silently re-label history the moment the share or the
-- hash changed, and would misattribute any rating whose session straddled UTC
-- midnight.
--
-- NULL means genuinely unknown, and that is the honest value for every existing
-- row: they predate the feature. The trainer treats NULL as "not usable as an
-- unbiased sample" rather than guessing.
ALTER TABLE review_events ADD COLUMN IF NOT EXISTS selection TEXT;

-- Analysis reads this as "give me the unbiased subsample for this user+lang",
-- which is a small slice of a large table.
CREATE INDEX IF NOT EXISTS idx_rev_selection
    ON review_events (user_id, lang, selection)
    WHERE selection IS NOT NULL;
