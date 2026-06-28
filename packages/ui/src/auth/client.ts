import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Supabase auth client. A host creates it from its OWN (public) Supabase config
// — the URL + publishable/anon key are safe in client code, like a Firebase web
// config. Kept out of the data views so they stay backend-agnostic; only login
// screens import this. Supabase owns session persistence + token refresh; the
// host mirrors the resulting token where it belongs (web → ApiClient bearer;
// desktop → the daemon's sync credential).
export function createAuthClient(url: string, anonKey: string): SupabaseClient {
  if (!url || !anonKey) {
    throw new Error(
      "createAuthClient: missing Supabase url / anon key (set VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY)",
    );
  }
  return createClient(url, anonKey, {
    auth: { persistSession: true, autoRefreshToken: true },
  });
}

export type { SupabaseClient, Session } from "@supabase/supabase-js";
