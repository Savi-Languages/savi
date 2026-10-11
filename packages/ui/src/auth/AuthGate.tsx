import { useEffect, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loadAudioSync } from "../lib/audioSyncSettings";
import { loadTranscriptSync, resetTranscriptSync } from "../lib/transcriptSyncSettings";
import { loadCaptureConsent, resetCaptureConsent, useConsentState } from "../lib/captureConsent";
import { loadCondensedPlayback } from "../lib/condensedPlayback";
import { loadWordToolsPreference, resetWordToolsPreference } from "../lib/wordToolsPreference";
import { loadAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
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
 * `<LoginForm>` until signed in, then renders `signedIn`. Hosts supply only what
 * to render when authed (their own views) — the gate itself is identical across
 * hosts, so the auth structure is never duplicated per platform.
 */
export default function AuthGate({ client, signedIn }: Props) {
  const { session, ready, error, retry } = useSession(client);
  const consent = useConsentState();
  const [configuredAccount,setConfiguredAccount] = useState<string|null>(null);

  useEffect(() => {
    const token = session?.access_token ?? "";
    api.setToken(token);
    setConfiguredAccount(session?.user.id ?? "");
    if (!token) {
      // Signing out clears the record so the next account is asked on its own
      // terms rather than inheriting this one's answer.
      resetCaptureConsent();
      resetWordToolsPreference();
      resetTranscriptSync();
    }
    // Load the user's roaming cloud settings (audio-sync config) HERE, right
    // after the token is set — not in <App>. App is a child, so its effects
    // run BEFORE this parent effect; loading there raced the token and fell
    // back to defaults on a fresh device (sync looked "off" until re-enabled).
    // Re-runs on token refresh, so a change made on another device propagates.
    if (token) {
      void loadAudioSync(api);
      void loadTranscriptSync(api);
      // The roaming target language, shared with the browser extension (SV-8).
      void loadAppLang(api);
      // Play-time condensation toggle (skip gaps between dialogue).
      void loadCondensedPlayback(api);
      // Word annotation is on by default; this loads an explicit opt-out.
      void loadWordToolsPreference(api);
      // Whether this account has been told what Savi listens to (SV-37).
      if (configuredAccount !== session?.user.id) void loadCaptureConsent(api);
    }
  }, [session?.access_token, session?.user.id]);

  if(error) return <div className="auth"><p role="alert">{error}</p><button onClick={retry}>Retry sign-in</button></div>;
  if (!ready || (session && configuredAccount !== session.user.id)) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
  if (consent.status === "error") {
    return <div className="auth">
      <p role="alert">Your account settings could not load. Check your connection and try again.</p>
      <button onClick={() => void loadCaptureConsent(api)}>Retry loading settings</button>
      <button onClick={() => void client.auth.signOut()}>Sign out</button>
    </div>;
  }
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
