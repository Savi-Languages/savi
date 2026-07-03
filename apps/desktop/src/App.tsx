import { useEffect } from "react";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { AuthGate, WordsView, createAuthClient } from "@savi/ui";
import { startPushLoop } from "./sync";

// The desktop is a CLOUD client (same Supabase login as web) that ALSO drains
// its local daemon's outbox to the cloud. Supabase config is public — from
// apps/desktop/.env. Supabase's own login/refresh calls go through the Tauri
// HTTP plugin (Rust-side) so they bypass webview CORS, exactly like the
// ApiClient's cloud/daemon calls.
const supabase = createAuthClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
  { fetch: (input, init) => tauriFetch(input as string | URL | Request, init) },
);

// While signed in, run the background push loop (daemon outbox → cloud). It
// owns its own interval/focus lifecycle; this just starts and stops it with the
// session via the effect cleanup.
function SignedIn({ email, signOut }: { email: string; signOut: () => void }) {
  useEffect(() => startPushLoop(), []);
  return (
    <>
      <WordsView onBack={() => {}} />
      <button className="web-signout" title={`Signed in as ${email}`} onClick={signOut}>
        Sign out
      </button>
    </>
  );
}

// The SAME shared <AuthGate> as apps/web — the desktop differs only in what it
// renders once signed in (words from the cloud + the background push loop).
export default function App() {
  return (
    <AuthGate
      client={supabase}
      signedIn={(session, signOut) => (
        <SignedIn email={session.user.email ?? ""} signOut={signOut} />
      )}
    />
  );
}
