import { loadTranscriptSync, resetTranscriptSync } from "../lib/transcriptSyncSettings";
import { loadWordToolsPreference, resetWordToolsPreference } from "../lib/wordToolsPreference";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loadAudioSync, resetAudioSync } from "../lib/audioSyncSettings";
import { loadCaptureConsent, resetCaptureConsent, useConsentState } from "../lib/captureConsent";
import { loadCondensedPlayback, resetCondensedPlayback } from "../lib/condensedPlayback";
import { loadAppLang, resetAppLang } from "../lib/appLang";
import { api } from "../lib/instances";
import { useSession } from "./useSession";
import ConsentScreen from "./ConsentScreen";
import LoginForm from "./LoginForm";

interface Props {
  client: SupabaseClient;
  /** Rendered once signed in, given the session + a sign-out callback. */
  signedIn: (session: Session, signOut: () => void) => ReactNode;
}

async function loadPreferences() {
  void loadTranscriptSync(api);void loadWordToolsPreference(api);
  // A failed boot may have left audio sync at its disabled default as well as
  // failing consent. Restore the preferences too before starting background I/O.
  const [audioSync] = await Promise.all([
    loadAudioSync(api), loadAppLang(api),
    loadCondensedPlayback(api),
  ]);
  return audioSync;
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
  const [preferences, setPreferences] = useState<"loading" | "ready" | "error">("loading");
  const [retrying, setRetrying] = useState(false);
  const retrySettings = useRef<() => void>(() => {});
  const settingsGeneration = useRef(0);

  useEffect(() => {
    const request = ++settingsGeneration.current;
    const isCurrent = () => request === settingsGeneration.current;
    const token = session?.access_token ?? "";
    const accountChanged = configuredAccount !== (session?.user.id ?? "");
    api.setToken(token);
    setConfiguredAccount(session?.user.id ?? "");
    if (accountChanged) {
      // Account-scoped values must neither remain visible nor be repopulated by
      // an old request while signed out or while the next account is loading.
      resetCaptureConsent();
      resetTranscriptSync();resetWordToolsPreference();
      resetAudioSync();
      resetAppLang();
      resetCondensedPlayback();
      setPreferences("loading");
    }
    // Load the user's roaming cloud settings (audio-sync config) HERE, right
    // after the token is set — not in <App>. App is a child, so its effects
    // run BEFORE this parent effect; loading there raced the token and fell
    // back to defaults on a fresh device (sync looked "off" until re-enabled).
    // Re-runs on token refresh, so a change made on another device propagates.
    if (token) {
      void loadPreferences().then((result) => {
        if (!isCurrent() || result === "stale") return;
        setPreferences(result === "loaded" ? "ready" : "error");
      });
      // Whether this account has been told what Savi listens to (SV-37).
      if (configuredAccount !== session?.user.id) void loadCaptureConsent(api);
      else if (consent.status === "error") {
        // A refreshed credential can recover consent immediately without
        // launching a second, racing preferences request.
        void loadCaptureConsent(api, { retry: true });
      }
    }
    return () => {
      if (isCurrent()) settingsGeneration.current++;
    };
  }, [session]);

  useEffect(() => {
    if (
      !session || configuredAccount !== session.user.id ||
      (consent.status !== "error" && preferences !== "error")
    ) return;
    let stopped = false;
    let busy = false;
    let delay = 5_000;
    let timer: ReturnType<typeof setTimeout>;
    setRetrying(false);
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => void retry(), delay);
      delay = Math.min(delay * 2, 30_000);
    };
    const retry = async () => {
      if (stopped || busy) return;
      clearTimeout(timer);
      if (navigator.onLine === false) { schedule(); return; }
      busy = true;
      setRetrying(true);
      try {
        const result = await loadPreferences();
        if (!stopped && result !== "stale") {
          setPreferences(result === "loaded" ? "ready" : "error");
        }
        if (!stopped && consent.status === "error") {
          await loadCaptureConsent(api, { retry: true });
        }
      } finally {
        if (!stopped) {
          busy = false;
          setRetrying(false);
          schedule();
        }
      }
    };
    const onWake = () => { if (!document.hidden) void retry(); };
    const onOnline = () => void retry();
    retrySettings.current = onOnline;
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      retrySettings.current = () => {};
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [configuredAccount, session?.user.id, consent.status, preferences]);

  useEffect(() => {
    if (!session || configuredAccount !== session.user.id || consent.status !== "error") return;
    let stopped = false;
    let busy = false;
    let delay = 5_000;
    let timer: ReturnType<typeof setTimeout>;
    setRetrying(false);
    const schedule = () => {
      if (stopped) return;
      clearTimeout(timer);
      timer = setTimeout(() => void retry(), delay);
      delay = Math.min(delay * 2, 30_000);
    };
    const retry = async () => {
      if (stopped || busy) return;
      clearTimeout(timer);
      if (navigator.onLine === false) { schedule(); return; }
      busy = true;
      setRetrying(true);
      try {
        await loadPreferences();
        if (!stopped) await loadCaptureConsent(api, { retry: true });
      } finally {
        if (!stopped) {
          busy = false;
          setRetrying(false);
          schedule();
        }
      }
    };
    const onWake = () => { if (!document.hidden) void retry(); };
    const onOnline = () => void retry();
    retrySettings.current = onOnline;
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    schedule();
    return () => {
      stopped = true;
      clearTimeout(timer);
      retrySettings.current = () => {};
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
    };
  }, [configuredAccount, session?.user.id, consent.status]);

  if(error) return <div className="auth"><p role="alert">{error}</p><button onClick={retry}>Retry sign-in</button></div>;
  if (
    !ready || (session && configuredAccount !== session.user.id) ||
    (session && preferences === "loading")
  ) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
  if (consent.status === "error" || preferences === "error") {
    return <div className="auth">
      <section className="auth-card" aria-labelledby="settings-recovery-title" aria-busy={retrying}>
        <h1 className="auth-title" id="settings-recovery-title">Let’s reconnect</h1>
        <p className="auth-sub" role="alert">Your account settings could not load.</p>
        <p className="auth-notice">Your local recordings are still on this device. Sync is paused until we can verify your settings.</p>
        <p className="auth-notice" role="status">{retrying ? "Checking your connection…" : "We’ll retry automatically. You can also try again now."}</p>
        <button className="auth-button" disabled={retrying} onClick={() => retrySettings.current()}>{retrying ? "Retrying…" : "Retry now"}</button>
        <button className="auth-switch auth-recovery-signout" onClick={() => void client.auth.signOut()}>Sign out</button>
      </section>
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
