import { useEffect, useLayoutEffect, useRef, useState } from "react";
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
  supabaseUrl && supabaseAnonKey ? createAuthClient(supabaseUrl, supabaseAnonKey) : null;

// The shared <AuthGate> handles login/token; once signed in we mount the whole
// @savi/ui app (episodes + words + synthesis + takes). The re-listen views read
// episodes from the daemon client, unconfigured on web until the cloud-audio PR
// — they render an error state. Sign-out lives in the app's settings drawer.
export default function App() {
  if (!supabase) {
    return (
      <div className="auth">
        <p className="auth-sub">
          Missing Supabase config. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY —
          locally in <code>apps/.env</code>, in CI as repo variables.
        </p>
      </div>
    );
  }
  return (
    <AuthGate
      client={supabase}
      onSignedOut={analytics?.clearIdentity}
      signedIn={(session, signOut) => (
        <IdentifiedApp key={session.user.id} session={session} signOut={signOut} />
      )}
    />
  );
}

function subscribeAccount(userId: string) {
  analytics?.identify(userId);
  return analytics?.subscribe();
}

function IdentifiedApp({ session, signOut }: { session: Session; signOut(): Promise<{ error: unknown }> }) {
  const [ready, setReady] = useState(false);
  const signOutAttempt = useRef<symbol>(undefined);
  const unsubscribe = useRef<() => void>(undefined);
  const userId = session.user.id;

  // Mount the new account's views after AuthGate has installed its API token
  // and the previous app has run its passive cleanup.
  useEffect(() => setReady(true), []);

  // Identified by account id ONLY.
  //
  // The wizard also sent `email`. Dropped deliberately: the id already
  // correlates a person's sessions, which is all any funnel here needs, and
  // the address is the one field that turns pseudonymous analytics into
  // personal data held by a third party — in a product whose pitch is that
  // what you watch stays yours. Add it back as one argument if you ever want
  // PostHog to be a support tool, but make that the decision it is.
  useLayoutEffect(() => {
    if (!ready) return;
    unsubscribe.current = subscribeAccount(userId);
    return () => {
      signOutAttempt.current = undefined;
      if (!unsubscribe.current) return;
      unsubscribe.current();
      unsubscribe.current = undefined;
      analytics?.releaseIdentity();
    };
  }, [ready, userId]);

  async function handleSignOut() {
    if (signOutAttempt.current) return;
    const attempt = Symbol();
    signOutAttempt.current = attempt;
    if (unsubscribe.current) {
      unsubscribe.current();
      unsubscribe.current = undefined;
      analytics?.reset();
    }

    try {
      const { error } = await signOut();
      if (!error) return;
    } catch {
      // Supabase can also reject before it returns an error result.
    }

    if (signOutAttempt.current !== attempt) return;
    try {
      if (!analytics) return;
      // Auth can change before React commits the corresponding unmount.
      const current = await supabase?.auth.getSession();
      if (signOutAttempt.current === attempt && current?.data.session?.user.id === userId && !current.error) {
        unsubscribe.current = subscribeAccount(userId);
      }
    } catch {
      // An unreadable session cannot confirm that this account is still signed in.
    } finally {
      if (signOutAttempt.current === attempt) signOutAttempt.current = undefined;
    }
  }

  return ready ? <SaviApp onSignOut={() => void handleSignOut()} /> : null;
}
