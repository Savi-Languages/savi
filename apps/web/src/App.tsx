import { useEffect } from "react";
import { api, createAuthClient, LoginForm, useSession, WordsView } from "@savi/ui";

// The web app is a CLOUD client, so it must sign in. Supabase config is public
// (safe in the bundle, like a Firebase web config) — from apps/web/.env.
const supabase = createAuthClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
);

// Auth gate: mirror the Supabase access token onto the shared ApiClient's bearer
// (login / refresh / logout), show the login until signed in. The data views
// stay auth-agnostic — they just use whatever token the ApiClient holds.
export default function App() {
  const { session, ready } = useSession(supabase);

  useEffect(() => {
    api.setToken(session?.access_token ?? "");
  }, [session]);

  if (!ready) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={supabase} />;

  return (
    <>
      <WordsView onBack={() => {}} />
      <button
        className="web-signout"
        title={`Signed in as ${session.user.email ?? ""}`}
        onClick={() => void supabase.auth.signOut()}
      >
        Sign out
      </button>
    </>
  );
}
