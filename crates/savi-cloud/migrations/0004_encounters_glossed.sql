-- Encounter context (SV-12/13 watching UX): how the token was encountered
-- w.r.t. translation aid — 'bare' (unaided, a retrieval opportunity),
-- 'glossed' (inline label shown unprompted — passive), 'hover_glossed'
-- (revealed on demand — active lookup). Historical rows and heard/ambient
-- encounters are bare. Values mirror savi-core's EncounterContext.
ALTER TABLE token_encounters
    ADD COLUMN IF NOT EXISTS encounter_context TEXT NOT NULL DEFAULT 'bare';

-- Defensive cleanup: a short-lived iteration of this migration (never
-- deployed) used a boolean `glossed` column. Fold it in and drop it.
DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns
               WHERE table_name = 'token_encounters' AND column_name = 'glossed') THEN
        UPDATE token_encounters SET encounter_context = 'glossed' WHERE glossed;
        ALTER TABLE token_encounters DROP COLUMN glossed;
    END IF;
END $$;
