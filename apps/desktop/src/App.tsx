import { useEffect } from "react";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { openUrl } from "@tauri-apps/plugin-opener";
import { AuthGate, App as SaviApp, createAuthClient, subscribeToAnalyticsEvents } from "@savi/ui";
import type { Session } from "@savi/ui";
import { provisionDaemonTrust, startSessionPublishing } from "./daemon-auth";
import { startDriveSyncLoop } from "./driveSync";
import { startFragmentMigration } from "./fragmentMigration";
import posthog, { analyticsOn, markInternalPreRelease } from "./posthog";
import { startPushLoop } from "./sync";

// Drive OAuth consent must open in the SYSTEM browser (Google rejects embedded
// webviews); the opener plugin is scoped to accounts.google.com in the
// capability manifest.
function openExternal(url: string): void {
  void openUrl(url);
}

// The desktop is a CLOUD client (same Supabase login as web) that ALSO drains
// its local daemon's outbox to the cloud. Supabase config is public — shared
// via apps/.env (the .env symlink). Supabase's own login/refresh calls go
// through the Tauri HTTP plugin (Rust-side) so they bypass webview CORS, like
// the ApiClient's cloud/daemon calls.
//
// Guard the config so a missing .env renders a clear message instead of
// throwing at module load (which would blank the whole window).
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase =
  supabaseUrl && supabaseAnonKey
    ? createAuthClient(supabaseUrl, supabaseAnonKey, {
        fetch: (input, init) => tauriFetch(input as string | URL | Request, init),
      })
    : null;

// While signed in: run the background push loop (daemon outbox → cloud),
// provision the daemon's account-JWT trust (JWKS + owner pin — re-runs on
// every session change, so token refreshes and key rotation propagate), and
// mount the whole @savi/ui app. Re-listen views read episodes from api.baseUrl
// (the cloud) for now — no episode source there yet, so they render empty until
// the next PR wires local-daemon episodes / cloud audio in. Sign-out lives in
// the app's settings drawer.
function SignedIn({ session, onSignOut }: { session: Session; onSignOut: () => void }) {
  useEffect(() => startPushLoop(), []);
  // The Drive upload loop: gated on the audioSync setting, so it no-ops until
  // the user turns sync on (same early return as offline/opted-out).
  useEffect(() => startDriveSyncLoop(), []);
  // One-off: bring already-synced Drive audio to the fragmented format
  // (0.29.0). Runs itself once per Drive connection and is a no-op after
  // that — see fragmentMigration.ts for why it cannot be a shell script.
  useEffect(() => startFragmentMigration(), []);
  useEffect(() => {
    void provisionDaemonTrust(session);
  }, [session]);
  // Publishing runs on its OWN timer rather than on session change: supabase-js
  // pauses auto-refresh while the window is hidden, so a backgrounded app stops
  // emitting session changes and the extension would sit on an expired token.
  useEffect(() => (supabase ? startSessionPublishing(supabase) : undefined), []);

  // Analytics: identify, then pipe the app's events out. Both no-ops when
  // analytics are off, so a dev run costs nothing and needs no keys.
  const userId = session.user.id;
  useEffect(() => {
    if (!analyticsOn) return;
    posthog.identify(userId);
    markInternalPreRelease();
    return () => posthog.reset();
  }, [userId]);
  useEffect(() => {
    if (!analyticsOn) return;
    return subscribeToAnalyticsEvents(({ event, properties }) =>
      posthog.capture(event, properties),
    );
  }, []);

  return <SaviApp onSignOut={onSignOut} openExternal={openExternal} />;
}

// The SAME shared <AuthGate> as apps/web — the desktop differs only in the
// background push loop.
export default function App() {
  if (!supabase) {
    return (
      <div className="auth">
        <p className="auth-sub">
          Missing Supabase config. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
          in <code>apps/.env</code>, and VITE_SAVI_API_URL in{" "}
          <code>apps/desktop/.env.local</code>.
        </p>
      </div>
    );
  }
  return (
    <AuthGate
      client={supabase}
      signedIn={(session, signOut) => <SignedIn session={session} onSignOut={signOut} />}
    />
  );
}
