-- Whether `key_value` holds ciphertext rather than the raw key (SV-10).
--
-- `api_keys` began as OpenSubtitles keys, which GET deliberately returns RAW
-- because the extension consumes them client-side. LLM provider keys (SV-10's
-- bring-your-own-key support) are different: they are billing credentials, and
-- nothing outside the cloud ever needs their value — the cloud is what calls
-- the provider. Those rows are sealed at rest with AES-256-GCM
-- (savi-cloud::crypto, key from SAVI_KEY_SEAL_SECRET, AAD-bound to
-- user_id|provider|id) and masked on read.
--
-- DEFAULT false, so every existing row keeps its exact current meaning and an
-- older cloud — which names its columns on read and omits this one on insert —
-- goes on working against a migrated database unchanged.
ALTER TABLE api_keys
    ADD COLUMN IF NOT EXISTS sealed BOOLEAN NOT NULL DEFAULT false;
