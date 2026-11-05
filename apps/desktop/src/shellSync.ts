// The webview's half of the cloud sync hand-over (savi#40).
//
// The outbox drain — schedule and HTTP both — lives in the SHELL now
// (src-tauri/src/cloud_sync.rs), because webview timers suspend whenever the
// window hides, and a tray app's window is hidden most of its life. What stays
// here is only what genuinely needs the webview: the Supabase session. This
// module hands each fresh access token to the shell, and answers the shell's
// "your token went stale" event by refreshing the session — the one thing the
// Rust side must never do itself, since two refreshers racing on one rotating
// refresh token is how sessions die (see savi#39's postmortem family).

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { api } from "@savi/ui";
import type { Session } from "@savi/ui";

/** The slice of the Supabase client the stale-token handler needs. */
export interface SessionRefresher {
  auth: {
    refreshSession(): Promise<{
      data: { session: Session | null };
      error: unknown;
    }>;
  };
}

/**
 * Hand the current session to the shell's sync loop. Called on sign-in and on
 * every token refresh (the `[session]` effect in App.tsx), so the loop always
 * pushes under a live token. Delivery errors propagate to the caller; silently
 * swallowing them would falsely report successful token recovery.
 */
export async function pushSessionToShell(session: Session): Promise<void> {
  await invoke("sync_set_session", {
    accessToken: session.access_token,
    expiresAt: session.expires_at ?? null,
    cloudBase: api.baseUrl,
  });
}

/** Stop the shell's drain on sign-out. */
export async function clearShellSession(): Promise<void> {
  try {
    await invoke("sync_clear_session");
  } catch {
    // Same dev-only skew as above.
  }
}

/**
 * The shell noticed the token it holds is (about to be) dead — refresh and
 * hand the new one over. Returns whether a fresh session was delivered.
 * A failure is left quiet: offline or signed-out mid-flight both mean the
 * shell keeps waiting and asks again next tick.
 */
export async function refreshStaleSession(
  client: SessionRefresher,
  push: (session: Session) => Promise<void> = pushSessionToShell,
): Promise<boolean> {
  try {
    const { data, error } = await client.auth.refreshSession();
    if (error || !data.session) return false;
    await push(data.session);
    return true;
  } catch {
    // Transport and IPC failures must leave recovery eligible on the next tick.
    return false;
  }
}

/**
 * Coalesce repeated shell events while one rotating-token refresh is active.
 */
export function staleTokenHandler(
  client: SessionRefresher,
  push: (session: Session) => Promise<void> = pushSessionToShell,
): (() => void) & { dispose: () => void } {
  let active = true;
  let inFlight: Promise<boolean> | null = null;
  const handle = () => {
    if (!active || inFlight) return;
    inFlight = refreshStaleSession(client, async (session) => {
      if (!active) throw new Error("Session listener was closed");
      await push(session);
    }).finally(() => {
      inFlight = null;
    });
  };
  handle.dispose = () => {
    active = false;
  };
  return handle;
}

/**
 * Subscribe to the shell's stale-token event. This is what keeps the loop fed
 * while the window is HIDDEN: supabase-js's own auto-refresh runs on the same
 * suspended timers as the old drain did, but event delivery is an explicit JS
 * evaluation and still runs — so the refresh happens exactly when the shell
 * needs it. Returns a cleanup fn.
 */
export function watchForStaleToken(client: SessionRefresher): () => void {
  const handle = staleTokenHandler(client);
  const unlisten = listen("savi://cloud-token-stale", handle).catch(
    () => () => {},
  ); // non-Tauri host (tests) — nothing to watch
  return () => {
    handle.dispose();
    void unlisten.then((un) => un());
  };
}
