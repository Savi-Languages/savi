// The desktop push loop: drain the local daemon's capture outbox and push it to
// the cloud under the user's token. This is the ONLY background task in the
// client (per the restructure: the daemon holds no cloud credential, so the
// signed-in client does all cloud I/O). Push is idempotent on the client UUID,
// so a crash between push and ack is safe — un-acked rows re-push next cycle.

import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { api } from "@savi/ui";

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

/** Shape we need off `GET /v2/outbox` — the full event objects pass straight
 *  through to the cloud; we only read `id` here, for the ack.
 *
 *  Every stream is optional: a daemon older than the client omits arrays it
 *  doesn't know about, and reading `.length` off `undefined` would throw and
 *  wedge the entire drain — including the streams that daemon *does* serve. */
interface OutboxBatch {
  encounters?: Array<{ id: string }>;
  actions?: Array<{ id: string }>;
  sessions?: Array<{ id: string }>;
}

const POLL_MS = 30_000;

export interface DrainDeps {
  /** The local daemon's base URL + LAN bearer token (from `get_server_info`). */
  getDaemon: () => Promise<{ url: string; token: string }>;
  /** The cloud base URL the events are pushed to. */
  cloudBase: () => string;
  /** The user's Supabase access token, or null when signed out. */
  cloudToken: () => string | null;
  /** Injected so this is unit-testable without Tauri. */
  fetchFn: typeof fetch;
}

/**
 * One drain cycle: pull the daemon's pending outbox, push it to the cloud, then
 * ack the daemon — strictly in that order, so the ack only ever fires AFTER the
 * cloud has stored the batch. Returns how many events moved (0 = outbox empty
 * or signed out). Throws on any transport/HTTP failure; the ack is skipped on a
 * failed push, leaving the rows pending for the next cycle.
 */
export async function drainCycle(deps: DrainDeps): Promise<number> {
  const cloudToken = deps.cloudToken();
  if (!cloudToken) return 0; // signed out — nothing to push under

  const { url, token } = await deps.getDaemon();
  const daemon = url.replace(/\/+$/, "");
  const cloud = deps.cloudBase().replace(/\/+$/, "");
  const daemonAuth = { authorization: `Bearer ${token}` };

  const outRes = await deps.fetchFn(`${daemon}/v2/outbox?limit=500`, { headers: daemonAuth });
  if (!outRes.ok) throw new Error(`outbox drain failed: HTTP ${outRes.status}`);
  const batch = (await outRes.json()) as OutboxBatch;
  const encounters = batch.encounters ?? [];
  const actions = batch.actions ?? [];
  const sessions = batch.sessions ?? [];
  // Must count EVERY stream: a zero here means "outbox empty" and skips the
  // push, so an omitted stream would silently never sync. It also has to stay
  // in lockstep with the ack below — counting rows we then fail to ack would
  // leave them pending and spin `startPushLoop`'s drain loop forever.
  const moved = encounters.length + actions.length + sessions.length;
  if (moved === 0) return 0;

  const pushRes = await deps.fetchFn(`${cloud}/v2/events`, {
    method: "POST",
    headers: { authorization: `Bearer ${cloudToken}`, "content-type": "application/json" },
    body: JSON.stringify(batch),
  });
  if (!pushRes.ok) throw new Error(`cloud push failed: HTTP ${pushRes.status}`);

  const ackRes = await deps.fetchFn(`${daemon}/v2/outbox/ack`, {
    method: "POST",
    headers: { ...daemonAuth, "content-type": "application/json" },
    body: JSON.stringify({
      encounterIds: encounters.map((e) => e.id),
      actionIds: actions.map((a) => a.id),
      sessionIds: sessions.map((s) => s.id),
    }),
  });
  // A failed ack has to be LOUD: the rows are safely in the cloud (idempotent
  // push), but returning `moved` past a rejected ack reports progress that
  // never happened — the same batch re-pushes every cycle and the outbox reads
  // as wedged with all three legs "working". The backlog incident wore exactly
  // that face (the failing leg was a client timeout on a slow push, but this
  // unchecked response was the other way for it to hide).
  if (!ackRes.ok) throw new Error(`outbox ack failed: HTTP ${ackRes.status}`);
  return moved;
}

/** The real Tauri-wired deps: daemon info via the `get_server_info` command,
 *  cloud base + token off the shared ApiClient, requests via the HTTP plugin. */
function tauriDeps(): DrainDeps {
  return {
    getDaemon: async () => {
      const info = await invoke<ServerInfo>("get_server_info");
      return { url: info.url, token: info.token };
    },
    cloudBase: () => api.baseUrl,
    cloudToken: () => api.token,
    fetchFn: (input, init) => tauriFetch(input as string | URL | Request, init),
  };
}

/**
 * Start draining while signed in. Runs on an interval plus on focus/visibility
 * (a hidden webview throttles timers — focus catches the backlog up). Drains in
 * batches until the outbox is empty each tick; failures leave events queued and
 * retry next tick. Returns a cleanup fn (call on sign-out / unmount).
 */
export function startPushLoop(deps: DrainDeps = tauriDeps()): () => void {
  let stopped = false;
  let running = false;

  async function tick(): Promise<void> {
    if (running || stopped) return;
    running = true;
    try {
      for (;;) {
        const moved = await drainCycle(deps);
        if (moved === 0 || stopped) break;
      }
    } catch {
      // Daemon/cloud unreachable or 401 — leave events queued; retry next tick.
    } finally {
      running = false;
    }
  }

  const timer = window.setInterval(() => void tick(), POLL_MS);
  const onWake = (): void => {
    if (!document.hidden) void tick();
  };
  window.addEventListener("focus", onWake);
  document.addEventListener("visibilitychange", onWake);
  void tick(); // drain immediately on sign-in

  return () => {
    stopped = true;
    window.clearInterval(timer);
    window.removeEventListener("focus", onWake);
    document.removeEventListener("visibilitychange", onWake);
  };
}
