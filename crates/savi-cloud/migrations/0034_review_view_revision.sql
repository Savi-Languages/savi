-- Indexed scalar invalidation replaces repeated transfers of immutable Review history.
CREATE TABLE IF NOT EXISTS review_view_revision (
 user_id TEXT PRIMARY KEY, revision BIGINT NOT NULL DEFAULT 0
);
CREATE OR REPLACE FUNCTION public.bump_review_view_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE owner TEXT;
BEGIN
 owner := CASE WHEN TG_OP = 'DELETE' THEN OLD.user_id ELSE NEW.user_id END;
 IF TG_TABLE_NAME = 'watch_review_context' AND
    (CASE WHEN TG_OP = 'DELETE' THEN to_jsonb(OLD)->>'key' ELSE to_jsonb(NEW)->>'key' END) NOT LIKE 'decision:%' THEN
    RETURN NULL;
 END IF;
 INSERT INTO public.review_view_revision(user_id,revision) VALUES(owner,1)
 ON CONFLICT(user_id) DO UPDATE SET revision=public.review_view_revision.revision+1;
 RETURN NULL;
END $$;
CREATE TRIGGER review_items_revision AFTER INSERT OR UPDATE OR DELETE ON watch_review
 FOR EACH ROW EXECUTE FUNCTION public.bump_review_view_revision();
CREATE TRIGGER review_actions_revision AFTER INSERT OR UPDATE OR DELETE ON watch_review_actions
 FOR EACH ROW EXECUTE FUNCTION public.bump_review_view_revision();
CREATE TRIGGER review_context_revision AFTER INSERT OR UPDATE OR DELETE ON watch_review_context
 FOR EACH ROW EXECUTE FUNCTION public.bump_review_view_revision();
CREATE TRIGGER review_sources_revision AFTER INSERT OR UPDATE OR DELETE ON review_content_manifests
 FOR EACH ROW EXECUTE FUNCTION public.bump_review_view_revision();
CREATE TRIGGER review_vocabulary_view_revision AFTER INSERT OR UPDATE OR DELETE ON review_vocabulary
 FOR EACH ROW EXECUTE FUNCTION public.bump_review_view_revision();
CREATE INDEX watch_review_point ON watch_review(user_id,(payload::jsonb->'learningPoint'->>'id'));
CREATE INDEX watch_review_source_text ON watch_review(user_id,(md5(payload::jsonb->>'lineText')));
CREATE INDEX watch_review_admissions ON watch_review_actions(user_id,((payload::jsonb->>'atMs')::bigint)) WHERE payload::jsonb->>'action'='admit';
CREATE INDEX review_recent_metadata ON review_analysis_jobs(user_id,interested DESC,available_at DESC,id);
