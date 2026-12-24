// Provision the embedded daemon with account-JWT trust while keeping the
// webview's LAN token as its durable capability credential.
//
// The daemon deliberately performs no outbound I/O, so it cannot fetch the
// Supabase JWKS itself. The webview — which has network via the Tauri HTTP
// plugin, plus the Supabase URL — fetches it and hands it over localhost:
// `POST /v2/auth/trust { jwks, ownerSub }`, authenticated by the LAN token
// from `get_server_info`. Runs on every session change (boot restore, login,
// the ~hourly token refresh), which is also how rotated signing keys reach
// the daemon. The session JWT travels separately as `X-Savi-Account`, so a
// stale or not-yet-provisioned JWT cannot lock the user out of local playback.

import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { daemonApi } from "@savi/ui";
import type { Session } from "@savi/ui";

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

const supabaseUrl: string | undefined = import.meta.env.VITE_SUPABASE_URL;

export function provisionDaemonTrust(session: Session): () => void {
  let active = true;
  daemonApi.setAccountToken("");
  void provision(session, () => active);
  return () => {
    active = false;
    daemonApi.setAccountToken("");
  };
}

async function provision(session: Session, active: () => boolean) {
  if (!supabaseUrl) return;
  let info: ServerInfo;
  try {
    info = await invoke<ServerInfo>("get_server_info");
  } catch {
    return; // embedded daemon not up — nothing to provision
  }
  try {
    if (!active()) return;
    const jwksRes = await tauriFetch(
      `${supabaseUrl}/auth/v1/.well-known/jwks.json`,
    );
    if (!jwksRes.ok) throw new Error(`JWKS fetch: HTTP ${jwksRes.status}`);
    const jwks = await jwksRes.json();

    if (!active()) return;
    const trustRes = await tauriFetch(
      `${info.url.replace(/\/+$/, "")}/v2/auth/trust`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${info.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jwks, ownerSub: session.user.id }),
      },
    );
    if (!trustRes.ok)
      throw new Error(`trust provisioning: HTTP ${trustRes.status}`);

    // Keep the LAN token as the bearer capability. The daemon verifies this
    // account identity independently for cloud-backed enrichment.
    if (active()) daemonApi.setAccountToken(session.access_token);
  } catch (e) {
    if (!active()) return;
    console.warn(
      "[savi] daemon trust provisioning failed; local playback remains " +
        "available",
      e,
    );
    daemonApi.setAccountToken("");
  }
}
