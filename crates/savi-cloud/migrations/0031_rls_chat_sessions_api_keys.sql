-- Row-level security on the two tables SV-10 added or reshaped.
--
-- The cloud is the ONLY reader and writer of these rows, and it connects as
-- the tables' owner, which RLS does not apply to (no FORCE). So nothing the
-- cloud does changes. What changes is everyone else: with RLS on and no
-- policy, Supabase's Data API roles (`anon`, `authenticated`) see no rows and
-- can write none. That matters because the web bundle ships the anon key,
-- and if the Data API exposes `public` these two tables were otherwise
-- readable and writable by anyone holding it — sealed provider keys in one,
-- and in the other an `object_key` that, before the cloud stopped trusting
-- it, pointed a row at somebody else's transcript.
--
-- Deliberately no policies. A policy is a grant; the right grant to clients
-- that are not the cloud is none.
ALTER TABLE chat_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
