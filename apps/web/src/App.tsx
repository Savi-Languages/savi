import { useLayoutEffect } from "react";
import {
  AuthGate,
  App as SaviApp,
  createAuthClient,
  type Session,
} from "@savi/ui";
import { startWebAnalytics } from "./posthog";

const analytics = startWebAnalytics(import.meta.env);

// The web app is a CLOUD client, so it must sign in. Supabase config is public
// (safe in the bundle, like a Firebase web config) — locally from apps/.env
// (via the .env symlink), in CI from repo variables (deploy-web.yml).
//
// Guard the config so a missing env renders a clear message instead of throwing
// at module load (which would blank the whole page).
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase =
  supabaseUrl && supabaseAnonKey
    ? createAuthClient(supabaseUrl, supabaseAnonKey)
    : null;

// The shared <AuthGate> handles login/token; once signed in we mount the whole
// @savi/ui app (episodes + words + synthesis + takes). The re-listen views read
// episodes from the daemon client, unconfigured on web until the cloud-audio PR
// — they render an error state. Sign-out lives in the app's settings drawer.
export default function App() {
  if (!supabase) {
    return (
      <div className="auth">
        <p className="auth-sub">
          Missing Supabase config. Set VITE_SUPABASE_URL and
          VITE_SUPABASE_ANON_KEY — locally in <code>apps/.env</code>, in CI as
          repo variables.
        </p>
      </div>
    );
  }
  return (
    <AuthGate
      client={supabase}
      onSignedOut={analytics?.clearIdentity}
      signedIn={(session, signOut) => (
        <IdentifiedApp
          key={session.user.id}
          session={session}
          signOut={signOut}
        />
      )}
    />
  );
}

function IdentifiedApp({
  session,
  signOut,
}: {
  session: Session;
  signOut(): void;
}) {
  const userId = session.user.id;

  // AuthGate unmounts this account before sign-out and keeps it unmounted
  // during recovery. Only resume attribution if it admits the account again.
  useLayoutEffect(() => {
    if (!analytics) return;
    analytics.identify(userId);
    const unsubscribe = analytics.subscribe();
    return () => {
      unsubscribe();
      analytics?.releaseIdentity();
    };
  }, [userId]);

  return (
    <SaviApp
      key={userId}
      accountId={userId}
      email={session.user.email}
      onSignOut={signOut}
    />
  );
}
