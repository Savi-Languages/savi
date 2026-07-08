-- SV-16 chore: stop persisting settings as raw JSON. Decompose `settings.value`
-- (JSONB, one object per key) into flat typed scalar rows — `key` becomes the
-- flattened dotted leaf path (e.g. `audioSync.enabled`), `value` the scalar as
-- text, `value_type` its JSON type. The HTTP contract is unchanged; the store
-- reassembles leaves on read.
--
-- Idempotent: guarded on the OLD jsonb `value` column still existing, so it runs
-- exactly once (re-runs are a no-op). Crash-safe within the run via IF NOT
-- EXISTS / ON CONFLICT. The only existing setting (audioSync) is a flat object
-- of scalars, so a one-level jsonb_each expansion covers all live data.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_name = 'settings' AND column_name = 'value' AND data_type = 'jsonb'
    ) THEN
        ALTER TABLE settings ADD COLUMN IF NOT EXISTS value_type TEXT;
        ALTER TABLE settings ADD COLUMN IF NOT EXISTS value_text TEXT;

        -- Expand each JSONB OBJECT row into one leaf row per (dotted) field.
        -- New leaf rows carry a `'null'::jsonb` placeholder for the still-NOT-NULL
        -- jsonb column; it is dropped below.
        -- `value_type` uses the store's tags: bool/number/string/null (Postgres'
        -- jsonb_typeof says 'boolean', which the Rust reader wouldn't recognize).
        INSERT INTO settings (user_id, key, value, value_text, value_type, version, updated_at_ms)
        SELECT s.user_id,
               s.key || '.' || e.key,
               'null'::jsonb,
               CASE jsonb_typeof(e.value)
                   WHEN 'string' THEN (e.value #>> '{}')
                   WHEN 'null' THEN ''
                   ELSE e.value::text
               END,
               CASE jsonb_typeof(e.value) WHEN 'boolean' THEN 'bool' ELSE jsonb_typeof(e.value) END,
               s.version,
               s.updated_at_ms
        FROM settings s, LATERAL jsonb_each(s.value) e
        WHERE jsonb_typeof(s.value) = 'object'
        ON CONFLICT (user_id, key) DO NOTHING;

        -- Any pre-existing SCALAR row keeps its key; fill the typed columns.
        UPDATE settings
        SET value_text = CASE jsonb_typeof(value)
                             WHEN 'string' THEN (value #>> '{}')
                             WHEN 'null' THEN ''
                             ELSE value::text
                         END,
            value_type = CASE jsonb_typeof(value) WHEN 'boolean' THEN 'bool' ELSE jsonb_typeof(value) END
        WHERE jsonb_typeof(value) <> 'object' AND value_text IS NULL;

        -- Drop the expanded object rows, then finalize the schema.
        DELETE FROM settings WHERE jsonb_typeof(value) = 'object';
        ALTER TABLE settings ALTER COLUMN value_text SET NOT NULL;
        ALTER TABLE settings ALTER COLUMN value_type SET NOT NULL;
        ALTER TABLE settings DROP COLUMN value;
        ALTER TABLE settings RENAME COLUMN value_text TO value;
    END IF;
END $$;
