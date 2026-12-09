-- A rebuildable read projection. Captured text and the action log remain
-- authoritative. Older cloud instances can still write either table.
ALTER TABLE watch_review ADD COLUMN IF NOT EXISTS shelf JSONB;
CREATE INDEX IF NOT EXISTS watch_review_shelf_dirty
    ON watch_review(user_id, ((payload::jsonb)->>'lang'), id) WHERE shelf IS NULL;
CREATE INDEX IF NOT EXISTS watch_review_shelf_episode
    ON watch_review(user_id, (shelf->>'lang'), (shelf->>'show'),
                    (shelf->>'episodeKey'));
CREATE INDEX IF NOT EXISTS watch_review_shelf_known
    ON watch_review(user_id, (shelf->>'lang'), (shelf->>'focus'))
    WHERE shelf->>'feedback' = 'already_known';
CREATE INDEX IF NOT EXISTS watch_review_actions_item_seq
    ON watch_review_actions(user_id, item_id, seq);
CREATE OR REPLACE FUNCTION invalidate_watch_review_shelf() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE watch_review SET shelf = NULL
    WHERE user_id = NEW.user_id AND id = NEW.item_id;
    RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS watch_review_shelf_changed ON watch_review_actions;
CREATE TRIGGER watch_review_shelf_changed AFTER INSERT ON watch_review_actions
FOR EACH ROW EXECUTE FUNCTION invalidate_watch_review_shelf();
