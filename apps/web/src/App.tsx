import { AuthGate, WordsView, createAuthClient } from "@savi/ui";

// The web app is a CLOUD client, so it must sign in. Supabase config is public
// (safe in the bundle, like a Firebase web config) — from apps/web/.env.
const supabase = createAuthClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
);

// The auth gate (login / token sync / loading) lives in @savi/ui so every host
// uses it identically — this shell only supplies what to render once signed in.
// The desktop client uses the SAME <AuthGate>, with its own signed-in content.
export default function App() {
  return (
    <AuthGate
      client={supabase}
      signedIn={(session, signOut) => (
        <>
          <WordsView onBack={() => {}} />
          <button
            className="web-signout"
            title={`Signed in as ${session.user.email ?? ""}`}
            onClick={signOut}
          >
            Sign out
          </button>
        </>
      )}
    />
  );
}
