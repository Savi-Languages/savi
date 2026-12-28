import ProgressSyncPanel from "../views/ProgressSyncPanel";
import AccountRecovery from "./AccountRecovery";
import {
  loadTranscriptSync,
  resetTranscriptSync,
} from "../lib/transcriptSyncSettings";
import {
  loadWordToolsPreference,
  resetWordToolsPreference,
} from "../lib/wordToolsPreference";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Session, SupabaseClient } from "@supabase/supabase-js";
import { loadAudioSync, resetAudioSync } from "../lib/audioSyncSettings";
import {
  loadCaptureConsent,
  resetCaptureConsent,
  useConsentState,
} from "../lib/captureConsent";
import {
  playbackChoice,
  loadCondensedPlayback,
  resetCondensedPlayback,
} from "../lib/condensedPlayback";
import { languageChoice, loadAppLang, resetAppLang } from "../lib/appLang";
import { api, drive, positions } from "../lib/instances";
import { resetRoute, setRouteSalt } from "../lib/navigation";
import { useSession } from "./useSession";
import LoadingLabel from "../views/LoadingLabel";
import ConsentScreen from "./ConsentScreen";
import LoginForm from "./LoginForm";

interface Props {
  client: SupabaseClient;
  beforeSignOut?: () => Promise<boolean>;
  signOutSession?: SupabaseClient["auth"]["signOut"];
  signInPaused?: boolean;
  onSignedOut?: () => void;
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
export default function AuthGate({
  client,
  beforeSignOut,
  signOutSession,
  signInPaused,
  onSignedOut,
  signedIn,
}: Props) {
  const { session, ready, error, retry } = useSession(client);
  const consent = useConsentState();
  const [configuredAccount, setConfiguredAccount] = useState<string | null>(
    null,
  );
  const [preferences, setPreferences] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [admitted, setAdmitted] = useState(false);
  const [exit, setExit] = useState<{
    account: string;
    failed: boolean;
  } | null>(null);
  const [startupGuest, explore] = useState(false);
  const [confirm, confirmExit] = useState<string | null>(null);
  const [guest, showGuest] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retrySettings = useRef<() => void>(() => {});
  const previous = useRef<string | null>(null);
  const account = session?.user.id ?? "";
  const token = session?.access_token ?? "";
  const visiting = !!account && guest === account;
  const confirming = !!account && confirm === account;
  const paused =
    visiting || startupGuest || confirming || exit?.account === account;

  useEffect(() => {
    if (ready && !session) onSignedOut?.();
  }, [ready, session, onSignedOut]);

  useEffect(() => {
    if (!ready) return;
    const changed = previous.current !== account;
    if (changed) {
      // A direct switch also needs to forget the previous user's deep link.
      if (previous.current) resetRoute();
      previous.current = account;
      drive.clearToken();
      resetCaptureConsent();
      resetTranscriptSync();
      resetWordToolsPreference();
      resetAudioSync();
      resetAppLang(account, api.baseUrl);
      resetCondensedPlayback();
      setPreferences("loading");
      setAdmitted(false);
      showGuest(null);
      confirmExit(null);
      setExit(null);
    }
    api.setToken(token);
    setConfiguredAccount(account);
    setRouteSalt(account);
    positions.setUser(account || null);
    setRetrying(false);
    if (!account || !token || paused) return;

    let stopped = false;
    let busy = false;
    let failed = false;
    let offlineSnapshot = false;
    let delay = 5_000;
    let timer: ReturnType<typeof setTimeout>;
    const active = () => !stopped;
    const language = languageChoice();
    const playback = playbackChoice();
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(
        () => void retry(),
        Math.max(delay, Math.ceil(api.settingsRetryDelay())),
      );
      delay = Math.min(delay * 2, 30_000);
    };

    // One settings snapshot per attempt. Local choices made during recovery
    // take precedence, including edits between a failure and its retry.
    async function check(initial: boolean, manual = false) {
      const settings = manual
        ? api.getSettings("captureConsent", { retry: "immediate" })
        : api.getSettings("captureConsent");
      void loadTranscriptSync(api, settings, active);
      void loadWordToolsPreference(api, settings, active);
      const [audio, lang, condensed, snapshot] = await Promise.all([
        loadAudioSync(api, settings, active),
        language === languageChoice()
          ? loadAppLang(api, settings, active)
          : "loaded",
        playback === playbackChoice()
          ? loadCondensedPlayback(api, settings, active)
          : "loaded",
        settings.catch(() => null),
        loadCaptureConsent(api, {
          settings,
          active,
          retry: !initial || !changed,
        }),
      ]);
      if (stopped) return;
      // Cached disclosure consent permits offline entry. Transcript uploads
      // still require a live settings response after reconnecting.
      offlineSnapshot = snapshot?.offline === true;
      failed =
        !snapshot ||
        audio !== "loaded" ||
        (lang !== "loaded" && language === languageChoice()) ||
        (condensed !== "loaded" && playback === playbackChoice());
      setPreferences(failed ? "error" : "ready");
      if (failed || offlineSnapshot) schedule();
      if (!failed) setAdmitted(true);
    }

    async function retry(trigger: "timer" | "reconnect" | "manual" = "timer") {
      if (stopped || busy || (!failed && !offlineSnapshot)) return;
      clearTimeout(timer);
      if (navigator.onLine === false) {
        schedule();
        return;
      }
      busy = true;
      setRetrying(true);
      try {
        if (trigger !== "timer" || offlineSnapshot)
          api.retrySettingsConnection();
        await check(false, trigger === "manual");
      } finally {
        busy = false;
        if (!stopped) setRetrying(false);
      }
    }
    let lastWake = -Infinity;
    const wake = () => {
      if (document.hidden || Date.now() - lastWake < 5_000) return;
      lastWake = Date.now();
      void retry("reconnect");
    };
    const reconnect = () => void retry("reconnect");
    retrySettings.current = () => void retry("manual");
    window.addEventListener("online", reconnect);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    void check(true);
    return () => {
      stopped = true;
      clearTimeout(timer);
      retrySettings.current = () => {};
      window.removeEventListener("online", reconnect);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [ready, token, account, paused]);

  const signOut = async () => {
    const attempt = { account, failed: false };
    confirmExit(null);
    setExit(attempt);
    try {
      if (beforeSignOut && !(await beforeSignOut()))
        throw new Error("Desktop sync did not stop");
      if (previous.current !== account) return;
      const result = await (signOutSession
        ? signOutSession()
        : client.auth.signOut());
      // A successful logout publishes SIGNED_OUT through useSession.
      if (!result?.error) return;
    } catch {
      // The account remains signed in. Offer retry without restarting sync.
    }
    setExit((current) =>
      current === attempt ? { account, failed: true } : current,
    );
  };

  if (visiting)
    return (
      <AccountRecovery
        welcome
        connected
        startup="Your private library is paused."
        retry={() => {
          api.retrySettingsConnection();
          setPreferences("loading");
          showGuest(null);
        }}
      />
    );
  if (error || startupGuest)
    return (
      <AccountRecovery
        startup={error || "Your private library is paused."}
        visiting={() => explore(true)}
        retry={() => {
          explore(false);
          if (error) retry();
        }}
      />
    );
  if (confirming)
    return (
      <div className="auth">
        <section className="auth-card">
          <h1 className="auth-title">Sign out?</h1>
          <p>
            Recordings and unsent changes stay on this device with this account.
          </p>
          <ProgressSyncPanel
            reconnect={() => {
              api.retrySettingsConnection();
              setPreferences("loading");
              confirmExit(null);
            }}
          />
          <button className="auth-switch" onClick={() => confirmExit(null)}>
            Cancel
          </button>
          <button className="auth-button" onClick={() => void signOut()}>
            Sign out anyway
          </button>
        </section>
      </div>
    );
  if (
    !ready ||
    (session && (!token || configuredAccount !== session.user.id)) ||
    (session && preferences === "loading")
  ) {
    return (
      <div className="auth">
        <p className="auth-sub" role="status">
          <LoadingLabel>Loading…</LoadingLabel>
        </p>
      </div>
    );
  }
  if (signInPaused) {
    return (
      <div className="auth">
        <p className="auth-sub" role="status">
          Stopping desktop sync…
        </p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
  // Unmount the signed-in host immediately. In particular, a slow or failed
  // sign-out must not let a token refresh restart desktop uploads.
  if (exit?.account === account) {
    return (
      <div className="auth">
        <section className="auth-card">
          {exit.failed ? (
            <>
              <p role="alert">
                Sign out could not finish. Check your connection and try again.
              </p>
              <button className="auth-button" onClick={() => void signOut()}>
                Retry sign out
              </button>
              <button className="auth-switch" onClick={() => setExit(null)}>
                Stay signed in
              </button>
            </>
          ) : (
            <p className="auth-sub" role="status">
              Signing out…
            </p>
          )}
        </section>
      </div>
    );
  }
  if (consent.status === "error" || (preferences === "error" && !admitted)) {
    return (
      <div className="auth">
        <section
          className="auth-card"
          aria-labelledby="settings-recovery-title"
          aria-busy={retrying}
        >
          <h1 className="auth-title" id="settings-recovery-title">
            Let’s reconnect
          </h1>
          <p className="auth-sub" role="alert">
            Your account settings could not load.
          </p>
          <p className="auth-notice">
            Your local recordings are still on this device. Sync is paused until
            we can verify your settings.
          </p>
          <p className="auth-notice" role="status">
            {retrying
              ? "Checking your connection…"
              : "We’ll retry automatically. You can also try again now."}
          </p>
          <button
            className="auth-button"
            disabled={retrying}
            onClick={() => retrySettings.current()}
          >
            {retrying ? "Retrying…" : "Retry now"}
          </button>
          <button className="auth-switch" onClick={() => showGuest(account)}>
            Back to welcome
          </button>
          <button
            className="auth-switch auth-recovery-signout"
            onClick={() => confirmExit(account)}
          >
            Sign out
          </button>
        </section>
      </div>
    );
  }
  // Consent is loaded by the effect above, which runs AFTER the first render —
  // so `unknown` is the normal state for a moment on every boot, not an error.
  // Showing the loading state through it is what stops the disclosure flashing
  // at somebody who accepted long ago on another device.
  if (consent.status === "unknown") {
    return (
      <div className="auth">
        <p className="auth-sub" role="status">
          <LoadingLabel>Loading…</LoadingLabel>
        </p>
      </div>
    );
  }
  if (consent.status === "needed") {
    return <ConsentScreen onDecline={() => void signOut()} />;
  }
  return <>{signedIn(session, () => void signOut())}</>;
}
