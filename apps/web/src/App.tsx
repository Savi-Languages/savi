import { useEffect, useRef } from "react";
import {
  AuthGate,
  App as SaviApp,
  createAuthClient,
  subscribeToAnalyticsEvents,
  type Session,
} from "@savi/ui";
import posthog, { analyticsOn, markInternalPreRelease } from "./posthog";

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
      signedIn={(session, signOut) => (
        <IdentifiedApp session={session} signOut={signOut} />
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
  const previousUserId = useRef<string | null>(null);
  const userId = session.user.id;

  // Identified by account id ONLY.
  //
  // The wizard also sent `email`. Dropped deliberately: the id already
  // correlates a person's sessions, which is all any funnel here needs, and
  // the address is the one field that turns pseudonymous analytics into
  // personal data held by a third party — in a product whose pitch is that
  // what you watch stays yours. Add it back as one argument if you ever want
  // PostHog to be a support tool, but make that the decision it is.
  useEffect(() => {
    if (!analyticsOn) return;
    if (previousUserId.current === userId) return;
    if (previousUserId.current) posthog.reset();
    posthog.identify(userId);
    markInternalPreRelease();
    previousUserId.current = userId;
  }, [userId]);

  useEffect(() => {
    if (!analyticsOn) return;
    return subscribeToAnalyticsEvents(({ event, properties }) =>
      posthog.capture(event, properties),
    );
  }, []);

  const handleSignOut = () => {
    if (analyticsOn) posthog.reset();
    signOut();
  };

  return <SaviApp key={userId} accountId={userId} onSignOut={handleSignOut} />;
}
