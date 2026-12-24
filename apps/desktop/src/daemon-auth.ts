// Provision the embedded daemon with account-JWT trust, then switch the
// webview's daemon client from the LAN token to the Supabase JWT.
//
// The daemon deliberately performs no outbound I/O, so it cannot fetch the
// Supabase JWKS itself. The webview — which has network via the Tauri HTTP
// plugin, plus the Supabase URL — fetches it and hands it over localhost:
// `POST /v2/auth/trust { jwks, ownerSub }`, authenticated by the LAN token
// from `get_server_info`. Runs on every session change (boot restore, login,
// the ~hourly token refresh), which is also how rotated signing keys reach
// the daemon. On any failure the daemon client simply keeps the LAN token —
// every daemon feature still works; only the account-auth upgrade is skipped.

import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { daemonApi, drainSoon } from "@savi/ui";
import { pushSessionToShell } from "./shellSync";
import type { Session } from "@savi/ui";

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

const supabaseUrl: string | undefined = import.meta.env.VITE_SUPABASE_URL;

export async function provisionDaemonTrust(
  session: Session,
  signal: AbortSignal,
  restored: boolean,
): Promise<void> {
  if (signal.aborted) return;
  if (restored) {
    daemonApi.setToken(session.access_token);
    drainSoon();
  }
  if (!supabaseUrl) return;
  let info: ServerInfo;
  try {
    info = await invoke<ServerInfo>("get_server_info");
  } catch {
    return; // embedded daemon not up — nothing to provision
  }
  try {
    if (signal.aborted) return;
    const jwksRes = await tauriFetch(
      `${supabaseUrl}/auth/v1/.well-known/jwks.json`,
    );
    if (!jwksRes.ok) throw new Error(`JWKS fetch: HTTP ${jwksRes.status}`);
    const jwks = await jwksRes.json();
    if (signal.aborted) return;

    const trustRes = await tauriFetch(
      `${info.url.replace(/\/+$/, "")}/v2/auth/trust`,
      {
        method: "POST",
        signal,
        headers: {
          authorization: `Bearer ${info.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jwks, ownerSub: session.user.id }),
      },
    );
    if (!trustRes.ok)
      throw new Error(`trust provisioning: HTTP ${trustRes.status}`);

    // Only now is the JWT a working credential — switch the bearer over. The
    // LAN token stays on mediaToken for <audio> ?token= URLs (the daemon
    // rejects JWTs in a query string, where they'd leak into logs).
    if (signal.aborted) return;
    const verified = await pushSessionToShell(session);
    if (signal.aborted || !verified) return;
    daemonApi.setToken(session.access_token);
    drainSoon();
  } catch (e) {
    if (signal.aborted || restored) return;
    console.warn(
      "[savi] daemon trust provisioning failed; keeping LAN token",
      e,
    );
    daemonApi.setToken(info.token);
  }
}
