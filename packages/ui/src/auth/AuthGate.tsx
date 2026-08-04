import { useEffect, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loadAudioSync } from "../lib/audioSyncSettings";
import { loadCondensedPlayback } from "../lib/condensedPlayback";
import { loadAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
import { useSession } from "./useSession";
import LoginForm from "./LoginForm";

interface Props {
  client: SupabaseClient;
  /** Rendered once signed in, given the session + a sign-out callback. */
  signedIn: (session: Session, signOut: () => void) => ReactNode;
}

/**
 * The shared cloud-auth gate for EVERY cloud client (web + desktop). Tracks the
 * Supabase session, mirrors its access token onto the shared `ApiClient`, shows
 * `<LoginForm>` until signed in, then renders `signedIn`. Hosts supply only what
 * to render when authed (their own views) — the gate itself is identical across
 * hosts, so the auth structure is never duplicated per platform.
 */
export default function AuthGate({ client, signedIn }: Props) {
  const { session, ready } = useSession(client);

  useEffect(() => {
    const token = session?.access_token ?? "";
    api.setToken(token);
    // Load the user's roaming cloud settings (audio-sync config) HERE, right
    // after the token is set — not in <App>. App is a child, so its effects
    // run BEFORE this parent effect; loading there raced the token and fell
    // back to defaults on a fresh device (sync looked "off" until re-enabled).
    // Re-runs on token refresh, so a change made on another device propagates.
    if (token) {
      void loadAudioSync(api);
      // The roaming target language, shared with the browser extension (SV-8).
      void loadAppLang(api);
      // Play-time condensation toggle (skip gaps between dialogue).
      void loadCondensedPlayback(api);
    }
  }, [session]);

  if (!ready) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
  return <>{signedIn(session, () => void client.auth.signOut())}</>;
}
