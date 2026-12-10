-- A rebuildable read projection. Captured text and the action log remain
-- authoritative. Older cloud instances can still write either table.
ALTER TABLE watch_review ADD COLUMN IF NOT EXISTS shelf JSONB;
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
