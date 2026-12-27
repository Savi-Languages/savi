import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useListening } from "./useListening";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  AuthGate,
  App as SaviApp,
  createAuthClient,
  getAppLang,
  subscribeToAnalyticsEvents,
  subscribeToAppLang,
} from "@savi/ui";
import type { LanguagePackClient, Session } from "@savi/ui";
import { pushAmbientScope } from "./ambientScope";
import { provisionDaemonTrust } from "./daemon-auth";
import { startDriveSyncLoop } from "./driveSync";
import { startFragmentMigration } from "./fragmentMigration";
import posthog, { analyticsOn, markInternalPreRelease } from "./posthog";
import {
  clearShellSession,
  pushSessionToShell,
  watchForStaleToken,
} from "./shellSync";

function openExternal(url: string): void {
  void openUrl(url);
}

const installing = new Map<string, ReturnType<LanguagePackClient>>();

const languagePacks: LanguagePackClient = (lang, download) => {
  const pending = installing.get(lang);
  if (pending) return pending;
  const result = invoke<Awaited<ReturnType<LanguagePackClient>>>(
    "language_pack",
    { lang, download },
  );
  if (!download) return result;
  const task = result.finally(() => installing.delete(lang));
  installing.set(lang, task);
  return task;
};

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
        fetch: (input, init) =>
          tauriFetch(input as string | URL | Request, init),
      })
    : null;

// While signed in: feed the SHELL's cloud sync loop (daemon outbox → cloud —
// the schedule and HTTP live in Rust since savi#40, because webview timers
// suspend with the hidden window), provision the daemon's account-JWT trust
// (JWKS + owner pin — re-runs on every session change, so token refreshes and
// key rotation propagate), and mount the whole @savi/ui app. Re-listen views
// read episodes from api.baseUrl (the cloud) for now — no episode source there
// yet, so they render empty until the next PR wires local-daemon episodes /
// cloud audio in. Sign-out lives in the app's settings drawer.
function SignedIn({
  session,
  onSignOut,
  stopShell,
}: {
  session: Session;
  onSignOut: () => void;
  stopShell: (retry?: boolean) => void;
}) {
  const [preparationPending, setPreparationPending] = useState(false);
  const [preparationConflict, setPreparationConflict] = useState(false);
  useEffect(() => {
    setPreparationPending(false);
    setPreparationConflict(false);
    let disposed = false;
    const listener = listen<{ status: string }>(
      "savi://review-preparation",
      ({ payload }) => {
        if (!disposed) {
          setPreparationPending(
            ["waiting_to_sync", "source_conflict"].includes(payload.status),
          );
          setPreparationConflict(payload.status === "source_conflict");
        }
      },
    );
    return () => {
      disposed = true;
      void listener.then((unlisten) => unlisten());
    };
  }, [session.user.id]);
  // Hand every fresh token to the shell's sync loop ([session] changes on the
  // ~hourly refresh too), answer its stale-token event by refreshing (the one
  // job that must stay with the webview — it owns the Supabase session), and
  // stop the loop on sign-out.
  useEffect(() => {
    return provisionDaemonTrust(session, pushSessionToShell);
  }, [session]);
  useLayoutEffect(
    () => (supabase ? watchForStaleToken(supabase) : undefined),
    [],
  );
  const mounted = useRef(0);
  useLayoutEffect(() => {
    const version = ++mounted.current;
    return () => {
      // A layout-effect replay leaves the same signed-in host mounted.
      queueMicrotask(() => {
        if (mounted.current === version) stopShell();
      });
    };
  }, [stopShell]);
  // The Drive upload loop: gated on the audioSync setting, so it no-ops until
  // the user turns sync on (same early return as offline/opted-out).
  useEffect(() => startDriveSyncLoop(), []);
  // One-off: bring already-synced Drive audio to the fragmented format
  // (0.29.0). Runs itself once per Drive connection and is a no-op after
  // that — see fragmentMigration.ts for why it cannot be a shell script.
  useEffect(() => startFragmentMigration(), []);
  // Scope the daemon's ambient capture to the language actually being studied.
  // The daemon holds no cloud credential, so it cannot read `targetLanguage`
  // itself — the webview pushes it, on boot and on every change. `loadAppLang`
  // runs in <AuthGate> and notifies subscribers, so the sign-in load reaches
  // this too rather than only later edits.
  useEffect(() => {
    void pushAmbientScope(getAppLang());
    return subscribeToAppLang(() => void pushAmbientScope(getAppLang()));
  }, []);

  // Analytics: identify, then pipe the app's events out. Both no-ops when
  // analytics are off, so a dev run costs nothing and needs no keys.
  const userId = session.user.id;
  const listening = useListening(userId);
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

  // Capture WARNINGS relayed from the daemon (suspicious-but-not-fatal
  // diagnostics — e.g. a 24-minute watch that condensed to 3 seconds). The
  // human line goes to the console; only the code + identifier-free numbers
  // go to PostHog, per the analytics doctrine (console capture is off there
  // because our console lines carry episode names).
  useEffect(() => {
    const unlisten = listen<{
      code: string;
      message: string;
      properties: Record<string, string | number | boolean>;
    }>("savi://capture-warning", ({ payload }) => {
      console.error(
        `savi: capture warning [${payload.code}] — ${payload.message}`,
      );
      if (analyticsOn) {
        posthog.capture("capture_warning", {
          code: payload.code,
          ...payload.properties,
        });
      }
    });
    return () => {
      void unlisten.then((un) => un());
    };
  }, []);

  // Did the PREVIOUS run end on its own terms?
  //
  // A process that dies cannot report its own death, and one that did — the
  // daemon taking the app down the first time it tapped a process — left
  // analytics completely silent while capture simply never worked. The next
  // start files the report instead. Asked for rather than pushed, because the
  // shell resolves this during setup, long before this listener exists.
  //
  // `take_` on the Rust side: once per crash, not once per webview reload.
  useEffect(() => {
    if (!analyticsOn) return;
    void invoke<string | null>("take_previous_unclean_exit")
      .then((previousVersion) => {
        if (!previousVersion) return;
        posthog.capture("previous_run_unclean_exit", {
          // Which release died, not merely that one did — the difference
          // between "a crash happened" and "0.51.9 crashes".
          previous_version: previousVersion,
        });
      })
      .catch(() => {
        // An older shell without the command. Nothing to report and nothing
        // to say about it.
      });
  }, []);

  // Capture LIFECYCLE facts relayed from the daemon (armed, stored, stored
  // with no audio, fault). Codes and numbers only — the daemon's stderr line
  // for the same moment names the episode and deliberately does not come this
  // way. No console.error: nothing here is wrong, and the terminal already has
  // the readable version.
  useEffect(() => {
    const unlisten = listen<{
      code: string;
      properties: Record<string, string | number | boolean>;
    }>("savi://capture-event", ({ payload }) => {
      if (analyticsOn) {
        posthog.capture(payload.code, payload.properties);
      }
    });
    return () => {
      void unlisten.then((un) => un());
    };
  }, []);

  return (
    <>
      {preparationPending && (
        <div
          role="status"
          className="px-4 py-2 text-sm bg-surface-2 text-muted"
        >
          {preparationConflict
            ? "Vocabulary preparation found conflicting transcript " +
              "versions. Automatic uploads for the unchanged source are " +
              "paused; your recordings and saved reviews are retained."
            : "Vocabulary preparation is waiting to sync. Savi will retry " +
              "automatically; your local recordings are retained."}
        </div>
      )}
      <SaviApp
        key={userId}
        accountId={userId}
        email={session.user.email}
        languagePacks={languagePacks}
        listening={listening}
        onSignOut={onSignOut}
        openExternal={openExternal}
      />
    </>
  );
}

// The SAME shared <AuthGate> as apps/web — the desktop differs only in the
// background push loop.
export default function App() {
  const [shellClear, setShellClear] = useState<
    "ready" | "pending" | "failed" | "retrying"
  >("ready");
  const clearAttempt = useRef(0);
  const stopShell = useCallback((retry = false) => {
    const attempt = ++clearAttempt.current;
    setShellClear(retry ? "retrying" : "pending");
    void clearShellSession().then((cleared) => {
      if (attempt === clearAttempt.current)
        setShellClear(cleared ? "ready" : "failed");
    });
  }, []);
  if (!supabase) {
    return (
      <div className="auth">
        <p className="auth-sub">
          Missing Supabase config. Set VITE_SUPABASE_URL and
          VITE_SUPABASE_ANON_KEY in <code>apps/.env</code>, and
          VITE_SAVI_API_URL in <code>apps/desktop/.env.local</code>.
        </p>
      </div>
    );
  }
  if (shellClear === "failed" || shellClear === "retrying") {
    return (
      <div className="auth">
        <section className="auth-card">
          <p role="alert">Desktop sync could not stop.</p>
          <button
            className="auth-button"
            disabled={shellClear === "retrying"}
            onClick={() => stopShell(true)}
          >
            Retry stopping sync
          </button>
        </section>
      </div>
    );
  }
  return (
    <AuthGate
      client={supabase}
      beforeSignOut={clearShellSession}
      signInPaused={shellClear === "pending"}
      signedIn={(session, signOut) => (
        <SignedIn
          key={session.user.id}
          session={session}
          onSignOut={signOut}
          stopShell={stopShell}
        />
      )}
    />
  );
}
