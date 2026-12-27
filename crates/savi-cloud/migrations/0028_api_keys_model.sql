-- Which model a user's own provider key should be spent on (SV-10).
--
-- On the ROW rather than in the settings KV, for two reasons. It is a property
-- of the key — two OpenAI keys can legitimately target different models — and
-- the chat chain is assembled on the `/v2/gloss` hot path (~900 calls an
-- episode), where a second lookup against a different table would double the
-- per-call cost for a value that always travels with the key anyway.
--
-- NULL = "whatever savi's default for that provider is", so a user who only
-- wants their own billing, not their own model choice, leaves it alone.
ALTER TABLE api_keys
    ADD COLUMN IF NOT EXISTS model TEXT;
