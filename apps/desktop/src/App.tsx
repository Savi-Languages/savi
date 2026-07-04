import { useEffect } from "react";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { AuthGate, App as SaviApp, createAuthClient } from "@savi/ui";
import { startPushLoop } from "./sync";

// The desktop is a CLOUD client (same Supabase login as web) that ALSO drains
// its local daemon's outbox to the cloud. Supabase config is public — from
// apps/desktop/.env. Supabase's own login/refresh calls go through the Tauri
// HTTP plugin (Rust-side) so they bypass webview CORS, like the ApiClient's
// cloud/daemon calls.
const supabase = createAuthClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
  { fetch: (input, init) => tauriFetch(input as string | URL | Request, init) },
);

// While signed in: run the background push loop (daemon outbox → cloud) and
// mount the whole @savi/ui app. Re-listen views read episodes from api.baseUrl
// (the cloud) for now — no episode source there yet, so they render empty until
// the next PR wires local-daemon episodes / cloud audio in. Sign-out lives in
// the app's settings drawer.
function SignedIn({ onSignOut }: { onSignOut: () => void }) {
  useEffect(() => startPushLoop(), []);
  return <SaviApp onSignOut={onSignOut} />;
}

// The SAME shared <AuthGate> as apps/web — the desktop differs only in the
// background push loop.
export default function App() {
  return (
    <AuthGate
      client={supabase}
      signedIn={(_session, signOut) => <SignedIn onSignOut={signOut} />}
    />
  );
}
