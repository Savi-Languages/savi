import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Supabase auth client. A host creates it from its OWN (public) Supabase config
// — the URL + publishable/anon key are safe in client code, like a Firebase web
// config. Kept out of the data views so they stay backend-agnostic; only login
// screens import this. Supabase owns session persistence + token refresh; the
// host mirrors the resulting token onto the ApiClient bearer.
//
// `options.fetch` swaps the transport Supabase uses for its OWN calls
// (login / refresh → supabase.co). The desktop passes the Tauri HTTP-plugin
// fetch so those run Rust-side and bypass webview CORS — the browser default is
// fine for web.
export function createAuthClient(
  url: string,
  anonKey: string,
  options?: {
    fetch?: typeof fetch;
    storage?: {
      getItem(key: string): Promise<string | null>;
      setItem(key: string, value: string): Promise<void>;
      removeItem(key: string): Promise<void>;
    };
    detectSessionInUrl?: boolean;
  },
): SupabaseClient {
  if (!url || !anonKey) {
    throw new Error(
      "createAuthClient: missing Supabase url / anon key (set " +
        "VITE_SUPABASE_URL + VITE_SUPABASE_ANON_KEY)",
    );
  }
  return createClient(url, anonKey, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      ...(options?.storage ? { storage: options.storage } : {}),
      ...(options?.detectSessionInUrl === false
        ? { detectSessionInUrl: false, flowType: "pkce" as const }
        : {}),
    },
    ...(options?.fetch ? { global: { fetch: options.fetch } } : {}),
  });
}

export type { SupabaseClient, Session } from "@supabase/supabase-js";
