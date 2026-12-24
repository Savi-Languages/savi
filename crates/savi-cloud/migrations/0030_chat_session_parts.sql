-- SV-10: a scene's transcript is appended per turn, not rewritten per turn.
--
-- `part_count` is how many turn objects sit beside the head object under the
-- session's prefix. Additive and defaulted, so a cloud that predates this
-- reads the table unchanged and every existing row means "one whole-transcript
-- object at `object_key`, no parts" — which is exactly what those rows are.
ALTER TABLE chat_sessions ADD COLUMN IF NOT EXISTS part_count INTEGER NOT NULL DEFAULT 0;
