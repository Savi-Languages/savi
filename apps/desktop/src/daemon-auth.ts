// Provision the embedded daemon with account-JWT trust while keeping the
// webview's LAN token as its durable capability credential.
//
// The daemon deliberately performs no outbound I/O, so it cannot fetch the
// Supabase JWKS itself. The webview — which has network via the Tauri HTTP
// plugin, plus the Supabase URL — fetches it and hands it over localhost:
// `POST /v2/auth/trust { jwks, ownerSub }`, authenticated by the LAN token
// from `get_server_info`. Runs on every session change (boot restore, login,
// the ~hourly token refresh), which is also how rotated signing keys reach
// the daemon. Local playback still uses the LAN bearer. Queued signed-in
// listens and flags use only the session JWT so the daemon must verify it.

import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { daemonApi, drainSoon } from "@savi/ui";
import type { Session } from "@savi/ui";

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

const supabaseUrl: string | undefined = import.meta.env.VITE_SUPABASE_URL;

// Refresh the local endpoint even if boot failed or the LAN token rotated.
// The account JWT never enters storage or a media URL.
export async function connectDaemon(active = () => true) {
  const info = await invoke<ServerInfo>("get_server_info");
  if (!active()) return;
  daemonApi.setBaseUrl(info.url);
  daemonApi.setToken(info.token);
  daemonApi.setMediaToken(info.token);
  return info;
}

const retryDelays = [1000, 3000, 10000, 30000, 60000];

// A trust POST changes the daemon's owner even if the initiating view
// unmounts. Serialize those writes so an older request cannot finish last.
let trustWrites = Promise.resolve();

export function provisionDaemonTrust(
  session: Session,
  verifyShellSession?: (session: Session) => Promise<boolean>,
): () => void {
  let active = true;
  let busy = false;
  let ready = false;
  let retry = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  daemonApi.setAccountToken("");
  const restored = verifyShellSession?.(session);
  let attributed = false;
  function attribute() {
    if (!active || attributed) return;
    attributed = true;
    daemonApi.setAccountToken(session.access_token);
    drainSoon();
  }
  void restored?.then((verified) => {
    if (verified) attribute();
  });
  function start() {
    if (!active || ready) return;
    clearTimeout(timer);
    if (busy) {
      retry = true;
      return;
    }
    busy = true;
    void provision(session, () => active).then(async (installed) => {
      const verified =
        installed &&
        active &&
        (!verifyShellSession || (await verifyShellSession(session)));
      busy = false;
      if (!active) return;
      if (verified) {
        ready = true;
        attribute();
      } else if (retry) {
        retry = false;
        start();
      } else if (failures < retryDelays.length) {
        timer = setTimeout(start, retryDelays[failures++]);
      }
    });
  }
  window.addEventListener("online", start);
  start();
  return () => {
    active = false;
    clearTimeout(timer);
    window.removeEventListener("online", start);
    daemonApi.setAccountToken("");
  };
}

async function provision(session: Session, active: () => boolean) {
  if (!supabaseUrl) return;
  const info = await connectDaemon(active).catch(() => undefined);
  if (!info) return;
  try {
    if (!active()) return;
    const jwksRes = await tauriFetch(
      `${supabaseUrl}/auth/v1/.well-known/jwks.json`,
      { connectTimeout: 10000 },
    );
    if (!jwksRes.ok) throw new Error(`JWKS fetch: HTTP ${jwksRes.status}`);
    const jwks = await jwksRes.json();

    if (!active()) return;
    const update = trustWrites.then(async () => {
      if (!active()) return;
      await daemonApi.waitForPlaybackWrites();
      if (!active()) return;
      const trustRes = await tauriFetch(
        `${info.url.replace(/\/+$/, "")}/v2/auth/trust`,
        {
          method: "POST",
          connectTimeout: 10000,
          headers: {
            authorization: `Bearer ${info.token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({ jwks, ownerSub: session.user.id }),
        },
      );
      if (!trustRes.ok)
        throw new Error(`trust provisioning: HTTP ${trustRes.status}`);
    });
    trustWrites = update.catch(() => {});
    await update;
    return active();
  } catch (e) {
    if (!active()) return;
    console.warn(
      "[savi] daemon trust provisioning failed; local playback remains " +
        "available",
      e,
    );
    return false;
  }
}
