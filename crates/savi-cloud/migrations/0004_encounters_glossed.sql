-- Gloss labeling (SV-12/13 watching UX): whether an inline gloss was
-- displayed for the token at encounter time. Aided vs bare exposure is a
-- Level-2 signal; historical rows (and heard/ambient encounters) are bare.
ALTER TABLE token_encounters
    ADD COLUMN IF NOT EXISTS glossed BOOLEAN NOT NULL DEFAULT FALSE;
