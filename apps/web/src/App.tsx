import { AuthGate, App as SaviApp, createAuthClient } from "@savi/ui";

// The web app is a CLOUD client, so it must sign in. Supabase config is public
// (safe in the bundle, like a Firebase web config) — from apps/web/.env.
const supabase = createAuthClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_ANON_KEY,
);

// The shared <AuthGate> handles login/token; once signed in we mount the whole
// @savi/ui app (episodes + words + synthesis + takes). The re-listen views read
// episodes from api.baseUrl (the cloud), which has no episode source yet — they
// render empty until the cloud-audio PR wires one up. Sign-out lives in the
// app's settings drawer.
export default function App() {
  return (
    <AuthGate
      client={supabase}
      signedIn={(_session, signOut) => <SaviApp onSignOut={signOut} />}
    />
  );
}
