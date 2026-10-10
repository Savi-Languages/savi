import { useEffect, useRef, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loadAudioSync } from "../lib/audioSyncSettings";
import {
  loadCaptureConsent,
  resetCaptureConsent,
  useConsentState,
} from "../lib/captureConsent";
import { loadCondensedPlayback } from "../lib/condensedPlayback";
import { loadAppLang } from "../lib/appLang";
import { api, positions } from "../lib/instances";
import { resetRoute, setRouteSalt } from "../lib/navigation";
import { useSession } from "./useSession";
import ConsentScreen from "./ConsentScreen";
import LoginForm from "./LoginForm";

interface Props {
  client: SupabaseClient;
  /** Rendered once signed in, given the session + a sign-out callback. */
  signedIn: (session: Session, signOut: () => void) => ReactNode;
}

/**
 * The shared cloud-auth gate for EVERY cloud client (web + desktop). Tracks the
 * Supabase session, mirrors its access token onto the shared `ApiClient`, shows
 * `<LoginForm>` until signed in, then renders `signedIn`. Hosts supply only
 * what to render when authed (their own views) — the gate itself is identical
 * across hosts, so the auth structure is never duplicated per platform.
 */
export default function AuthGate({ client, signedIn }: Props) {
  const { session, ready } = useSession(client);
  const consent = useConsentState();

  // Was someone signed in? Distinguishes a SIGN-OUT (reset the route, so the
  // next account doesn't open inside this one's episode) from a signed-out
  // BOOT on a deep link (keep it: that's where they land after logging in).
  const hadTokenRef = useRef(false);

  useEffect(() => {
    const token = session?.access_token ?? "";
    api.setToken(token);
    if (!token) {
      // Signing out clears the record so the next account is asked on its own
      // terms rather than inheriting this one's answer.
      resetCaptureConsent();
      // Here and not in <App>'s unmount: App also unmounts for a consent
      // re-check or a StrictMode remount, and resetting there threw away
      // the URL the user was on.
      if (hadTokenRef.current) resetRoute();
    }
    // URL tokens are keyed by the user, so the next account's links (and its
    // back stack) don't resolve to this one's shows. Stable per user, so a
    // link reopens on any of their devices.
    setRouteSalt(session?.user?.id ?? "");
    // Resume points too: the next account on this device must not resume at
    // (or push to its own cloud) this one's position. Runs after the
    // signed-out commit, so the player's unmount flush still lands here.
    positions.setUser(session?.user?.id ?? null);
    hadTokenRef.current = token !== "";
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
      // Whether this account has been told what Savi listens to (SV-37).
      void loadCaptureConsent(api);
    }
  }, [session?.access_token, session?.user.id]);

  if (!ready) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
  // Consent is loaded by the effect above, which runs AFTER the first render —
  // so `unknown` is the normal state for a moment on every boot, not an error.
  // Showing the loading state through it is what stops the disclosure flashing
  // at somebody who accepted long ago on another device.
  if (consent.status === "unknown") {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (consent.status === "needed") {
    return <ConsentScreen onDecline={() => void client.auth.signOut()} />;
  }
  return <>{signedIn(session, () => void client.auth.signOut())}</>;
}
