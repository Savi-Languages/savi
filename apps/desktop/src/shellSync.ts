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

// Serial IPC prevents a late sign-in from overwriting a newer clear.
// Invalidate refreshes immediately, before waiting for the previous IPC.
let generation = 0;
let pending = Promise.resolve(false);
let clearFailed = false;
let clearing: { version: number; result: Promise<boolean> } | null = null;

export function pushSessionToShell(session: Session): Promise<boolean> {
  const version = ++generation;
  const data = {
    userId: session.user.id,
    accessToken: session.access_token,
    expiresAt: session.expires_at ?? null,
    cloudBase: api.baseUrl,
  };
  pending = pending.then(async () => {
    if (version !== generation || clearFailed) return false;
    try {
      const verified = await invoke<boolean>("sync_set_session", data);
      return version === generation && verified === true;
    } catch {
      return false;
    }
  });
  return pending;
}

export function clearShellSession(): Promise<boolean> {
  if (clearing?.version === generation) return clearing.result;
  const version = ++generation;
  // A newer set may fail. Never skip the clear that stops the old user.
  // Both attempts share one queue slot so a retry cannot clear a new login.
  pending = pending.then(async () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // The native clear returns unit. Resolution confirms it.
        await invoke<void>("sync_clear_session");
        clearFailed = false;
        return true;
      } catch {
        // Retry once, then tell the host that the old token may remain.
      }
    }
    clearFailed = true;
    return false;
  });
  clearing = { version, result: pending };
  void pending.then(() => {
    if (clearing?.version === version) clearing = null;
  });
  return pending;
}

/**
 * The shell noticed the token it holds is (about to be) dead — refresh and
 * hand the new one over. Returns whether a fresh session was delivered.
 * A failure is left quiet: offline or signed-out mid-flight both mean the
 * shell keeps waiting and asks again next tick.
 */
export async function refreshStaleSession(
  client: SessionRefresher,
  push: (session: Session) => Promise<void | boolean> = pushSessionToShell,
): Promise<boolean> {
  const started = generation;
  try {
    const { data, error } = await client.auth.refreshSession();
    if (started !== generation || error || !data.session) return false;
    return (await push(data.session)) !== false;
  } catch {
    // A disconnected client can reject instead of returning an error.
    return false;
  }
}

/**
 * Coalesce repeated shell events while one rotating-token refresh is active.
 */
export function staleTokenHandler(
  client: SessionRefresher,
  push: (session: Session) => Promise<void | boolean> = pushSessionToShell,
) {
  let active = true;
  let inFlight: Promise<boolean> | null = null;
  const handle = () => {
    if (!active || inFlight) return;
    inFlight = refreshStaleSession(client, async (session) =>
      active ? push(session) : false,
    ).finally(() => {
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
  const refresh = staleTokenHandler(client);
  const unlisten = listen("savi://cloud-token-stale", refresh).catch(
    () => undefined,
  );
  return () => {
    refresh.dispose();
    void unlisten.then((un) => un?.()).catch(() => {});
  };
}
