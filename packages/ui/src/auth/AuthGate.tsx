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
  const { session, ready, error, retry } = useSession(client);
  const consent = useConsentState();
  const [configuredAccount, setConfiguredAccount] = useState<string | null>(
    null,
  );
  const [preferences, setPreferences] = useState<"loading" | "ready" | "error">(
    "loading",
  );
  const [admitted, setAdmitted] = useState(false);
  const [signOutError, setSignOutError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const retrySettings = useRef<() => void>(() => {});
  const previous = useRef<string | null>(null);
  const account = session?.user.id ?? "";
  const token = session?.access_token ?? "";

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
      setSignOutError(false);
    }
    api.setToken(token);
    setConfiguredAccount(account);
    setRouteSalt(account);
    positions.setUser(account || null);
    setRetrying(false);
    if (!account || !token) return;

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
    async function check(initial: boolean) {
      const settings = api.getSettings("captureConsent");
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

    async function retry(reconnect = false) {
      if (stopped || busy || (!failed && !offlineSnapshot)) return;
      clearTimeout(timer);
      if (navigator.onLine === false) {
        schedule();
        return;
      }
      busy = true;
      setRetrying(true);
      try {
        if (reconnect || offlineSnapshot) api.retrySettingsConnection();
        await check(false);
      } finally {
        busy = false;
        if (!stopped) setRetrying(false);
      }
    }
    let lastWake = -Infinity;
    const wake = () => {
      if (document.hidden || Date.now() - lastWake < 5_000) return;
      lastWake = Date.now();
      void retry(true);
    };
    const reconnect = () => void retry(true);
    retrySettings.current = reconnect;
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
  }, [ready, token, account]);

  const signOut = async () => {
    try {
      const result = await client.auth.signOut();
      setSignOutError(Boolean(result?.error));
    } catch {
      setSignOutError(true);
    }
  };

  if (error)
    return (
      <div className="auth">
        <p role="alert">{error}</p>
        <button onClick={retry}>Retry sign-in</button>
      </div>
    );
  if (
    !ready ||
    (session && (!token || configuredAccount !== session.user.id)) ||
    (session && preferences === "loading")
  ) {
    return (
      <div className="auth">
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (!session) return <LoginForm client={client} />;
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
          <button
            className="auth-switch auth-recovery-signout"
            onClick={() => void signOut()}
          >
            Sign out
          </button>
          {signOutError && (
            <p role="alert">
              Sign out could not finish. Check your connection and try again.
            </p>
          )}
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
        <p className="auth-sub">Loading…</p>
      </div>
    );
  }
  if (consent.status === "needed") {
    return (
      <>
        <ConsentScreen onDecline={() => void signOut()} />
        {signOutError && (
          <p role="alert">
            Sign out could not finish. Check your connection and try again.
          </p>
        )}
      </>
    );
  }
  return (
    <>
      {signedIn(session, () => void signOut())}
      {signOutError && (
        <p role="alert">
          Sign out could not finish. Check your connection and try again.
        </p>
      )}
    </>
  );
}
