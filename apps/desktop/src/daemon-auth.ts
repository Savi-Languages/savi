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
import { daemonApi } from "@savi/ui";
import type { Session } from "@savi/ui";

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

const supabaseUrl: string | undefined = import.meta.env.VITE_SUPABASE_URL;

export async function provisionDaemonTrust(session: Session): Promise<void> {
  if (!supabaseUrl) return;
  let info: ServerInfo;
  try {
    info = await invoke<ServerInfo>("get_server_info");
  } catch {
    return; // embedded daemon not up — nothing to provision
  }
  try {
    const jwksRes = await tauriFetch(`${supabaseUrl}/auth/v1/.well-known/jwks.json`);
    if (!jwksRes.ok) throw new Error(`JWKS fetch: HTTP ${jwksRes.status}`);
    const jwks = await jwksRes.json();

    const trustRes = await tauriFetch(`${info.url.replace(/\/+$/, "")}/v2/auth/trust`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${info.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ jwks, ownerSub: session.user.id }),
    });
    if (!trustRes.ok) throw new Error(`trust provisioning: HTTP ${trustRes.status}`);

    // Only now is the JWT a working credential — switch the bearer over. The
    // LAN token stays on mediaToken for <audio> ?token= URLs (the daemon
    // rejects JWTs in a query string, where they'd leak into logs).
    daemonApi.setToken(session.access_token);
  } catch (e) {
    console.warn("[savi] daemon trust provisioning failed; keeping LAN token", e);
    daemonApi.setToken(info.token);
  }
}

// ── Browser-extension session handoff (native messaging) ────────────────
//
// The extension needs the account for its own direct cloud calls (gloss,
// words, roaming settings), so daemon-side relay alone can't cover it. Rather
// than a second sign-in, the app publishes its ACCESS token where a
// native-messaging host can read it, and the browser hands it to the pinned
// extension ID only.
//
// Deliberately not an endpoint on the daemon: that bearer is a static LAN
// token which this design shares with the phone player, so serving the account
// behind it would make sniffing the LAN equivalent to taking the account.
//
// Deliberately not the refresh token: GoTrue rotates them, and two clients
// refreshing one lineage sign each other out at random. The app remains the
// only refresher and republishes here on every session change.

/** Savi's extension IDs. The manifest `key` pins these, so a dev-loaded build
 *  and a store build keep stable, known ids — both are allowed so switching
 *  between them needs no reinstall. */
const SAVI_EXTENSION_IDS = ["hkledmpjpaehamkiehglnbelcpdflcab"];

let hostInstalled = false;

export async function publishSessionToExtension(session: Session): Promise<void> {
  try {
    // Install once per app run; the manifest records an absolute path, so it
    // is rewritten rather than assumed correct after a rebuild or move.
    if (!hostInstalled) {
      await invoke("install_native_messaging_host", { extensionIds: SAVI_EXTENSION_IDS });
      hostInstalled = true;
    }
    await invoke("publish_session", {
      accessToken: session.access_token,
      // Supabase gives seconds; fall back to an hour if the field is absent.
      expiresAt: session.expires_at ?? Math.floor(Date.now() / 1000) + 3600,
      email: session.user.email ?? "",
      userId: session.user.id,
    });
  } catch (e) {
    // A failure here costs the extension its auto-sign-in, nothing more — it
    // still has its own sign-in. Never let it break the app's own session.
    console.warn("[savi] could not publish the session to the extension", e);
  }
}

/** Just the slice of the Supabase client this needs — typed structurally so
 *  the desktop app doesn't take a direct dependency on supabase-js for it. */
interface SessionSource {
  auth: { getSession: () => Promise<{ data: { session: Session | null } }> };
}

/**
 * Keep the published token live.
 *
 * Publishing only on session change is not enough, and this bit in practice:
 * supabase-js PAUSES its auto-refresh while the window is hidden, so an app
 * left in the background for an hour stops refreshing, `onAuthStateChange`
 * never fires, and the file keeps an expired token — the extension silently
 * loses access with nothing to indicate why.
 *
 * So re-publish on a timer, asking the client for the session each time:
 * `getSession()` refreshes it when it is close to expiry, which both renews the
 * app's own token and republishes a live one here.
 *
 * Returns its own teardown, for a React effect.
 */
export function startSessionPublishing(client: SessionSource): () => void {
  const publish = async () => {
    try {
      const { data } = await client.auth.getSession();
      if (data.session) {
        await publishSessionToExtension(data.session);
      } else {
        await revokeExtensionSession();
      }
    } catch (e) {
      console.warn("[savi] session republish failed", e);
    }
  };

  void publish();
  // Well inside the ~hour token lifetime, so a missed tick (asleep, throttled)
  // still leaves several chances before the published token goes stale.
  const timer = setInterval(() => void publish(), 5 * 60 * 1000);
  return () => clearInterval(timer);
}

/** Stop publishing, so the extension reads signed-out on its next ask. */
export async function revokeExtensionSession(): Promise<void> {
  try {
    await invoke("clear_published_session");
  } catch (e) {
    console.warn("[savi] could not clear the published session", e);
  }
}
