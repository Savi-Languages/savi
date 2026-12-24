-- Latest deliberate Japanese word decisions feed the shared knowledge read.
-- No event rewriting, imported Anki events, or synthetic review grades.
CREATE INDEX IF NOT EXISTS idx_review_word_corrections
ON learning_actions(user_id, lemma, occurred_at_ms DESC, id DESC)
WHERE lang='ja' AND kind IN ('marked_known','target_dismissed_known','mined','flagged');
