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

function handoff(command: string, data?: Record<string, unknown>) {
  const version = ++generation;
  pending = pending.then(async () => {
    if (version !== generation) return false;
    try {
      const verified = await invoke<boolean>(command, data);
      return version === generation && verified === true;
    } catch {
      // A development shell may predate session handoff.
      return false;
    }
  });
  return pending;
}

export function pushSessionToShell(session: Session): Promise<boolean> {
  return handoff("sync_set_session", {
    userId: session.user.id,
    accessToken: session.access_token,
    expiresAt: session.expires_at ?? null,
    cloudBase: api.baseUrl,
  });
}

export async function clearShellSession(): Promise<void> {
  await handoff("sync_clear_session");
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
  const { data, error } = await client.auth.refreshSession();
  if (started !== generation || error || !data.session) return false;
  return (await push(data.session)) !== false;
}

/**
 * Coalesce repeated shell events while one rotating-token refresh is active.
 */
export function staleTokenHandler(
  client: SessionRefresher,
  push: (session: Session) => Promise<void | boolean> = pushSessionToShell,
): () => void {
  let inFlight: Promise<boolean> | null = null;
  return () => {
    if (inFlight) return;
    inFlight = refreshStaleSession(client, push).finally(() => {
      inFlight = null;
    });
  };
}

/**
 * Subscribe to the shell's stale-token event. This is what keeps the loop fed
 * while the window is HIDDEN: supabase-js's own auto-refresh runs on the same
 * suspended timers as the old drain did, but event delivery is an explicit JS
 * evaluation and still runs — so the refresh happens exactly when the shell
 * needs it. Returns a cleanup fn.
 */
export function watchForStaleToken(client: SessionRefresher): () => void {
  let active = true;
  const refresh = staleTokenHandler(client);
  const unlisten = listen("savi://cloud-token-stale", () => {
    if (active) refresh();
  }).catch(() => () => {}); // non-Tauri host (tests) — nothing to watch
  return () => {
    active = false;
    void unlisten.then((un) => un());
  };
}
