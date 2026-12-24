-- Reading keeps the original JSON as text, including escaped NULs.
-- PostgreSQL jsonb cannot represent those, even outside the selected
-- sentence. A space in the derived Review copy preserves byte limits
-- and keeps the words on opposite sides of the NUL separate.
-- Escape paired backslashes first so a literal \u0000 stays literal.
CREATE OR REPLACE FUNCTION public.review_reading_json(raw text) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE SET search_path = '' AS $$
    SELECT CASE WHEN strpos(raw, E'\\u0000') = 0 THEN raw::jsonb
        ELSE replace(replace(raw, E'\\\\', E'\\u005c'),
                     E'\\u0000', ' ')::jsonb END
$$;

CREATE OR REPLACE FUNCTION public.enqueue_reading_review_source()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE doc jsonb := public.review_reading_json(NEW.document);
BEGIN
    IF doc->>'lang' = 'ja' THEN
        INSERT INTO public.review_reading_sources
            (user_id, document_id, total_sentences)
        VALUES (NEW.user_id, NEW.id, jsonb_array_length(doc->'sentences'))
        ON CONFLICT DO NOTHING;
    END IF;
    RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS reading_review_source ON reading_documents;
CREATE TRIGGER reading_review_source AFTER INSERT ON reading_documents
    FOR EACH ROW EXECUTE FUNCTION public.enqueue_reading_review_source();

-- Existing queues retain their position, delay and blocked state.
INSERT INTO review_reading_sources (user_id, document_id, total_sentences)
SELECT user_id, id,
       jsonb_array_length(public.review_reading_json(document)->'sentences')
FROM reading_documents
WHERE public.review_reading_json(document)->>'lang' = 'ja'
ON CONFLICT DO NOTHING;
