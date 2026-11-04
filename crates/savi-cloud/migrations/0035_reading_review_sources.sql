-- Text already saved with explicit Reading sync consent. Analysis still needs
-- saviBackgroundReview opt-in, checked by the source worker and again by AI jobs.
CREATE TABLE review_reading_sources (
 user_id TEXT NOT NULL, document_id TEXT NOT NULL, next_sentence INTEGER NOT NULL DEFAULT 0, total_sentences INTEGER NOT NULL,
 available_at BIGINT NOT NULL DEFAULT 0, blocked BOOLEAN NOT NULL DEFAULT FALSE,
 PRIMARY KEY(user_id,document_id),
 FOREIGN KEY(user_id,document_id) REFERENCES reading_documents(user_id,id) ON DELETE CASCADE
);
CREATE INDEX review_reading_sources_ready ON review_reading_sources(available_at) WHERE next_sentence<total_sentences;
CREATE FUNCTION public.enqueue_reading_review_source() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
 IF NEW.document::jsonb->>'lang'='ja' THEN
  INSERT INTO public.review_reading_sources(user_id,document_id,total_sentences) VALUES(NEW.user_id,NEW.id,jsonb_array_length(NEW.document::jsonb->'sentences')) ON CONFLICT DO NOTHING;
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER reading_review_source AFTER INSERT ON reading_documents FOR EACH ROW EXECUTE FUNCTION public.enqueue_reading_review_source();
INSERT INTO review_reading_sources(user_id,document_id,total_sentences)
 SELECT user_id,id,jsonb_array_length(document::jsonb->'sentences') FROM reading_documents WHERE document::jsonb->>'lang'='ja' ON CONFLICT DO NOTHING;
