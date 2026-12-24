import { Capacitor, registerPlugin } from "@capacitor/core";
import { api, queue, drainSoon } from "../../../packages/ui/src/lib/instances";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import {
  configureNativeListeningTime,
  configureNativeHeard,
} from "../../../packages/ui/src/lib/playbackElement";
import { listeningSync, type ListeningBridge } from "./listeningSync";
import { heardSync, type HeardBridge } from "./heardSync";

configureNativeListeningTime(Capacitor.getPlatform() === "android");
// Capture remains local/offline-capable. Upload is gated separately below so
// older servers cannot turn lost responses into duplicate native encounters.
const nativeHeard = Capacitor.getPlatform() === "android";
configureNativeHeard(nativeHeard);

/** Mounted only behind AuthGate and account-cache readiness, outside the player
 * page. Never drain activity before the existing consent/account gates load. */
export function installNativeListening(owner: string): () => void {
  if (Capacitor.getPlatform() !== "android") return () => {};
  let live = true;
  const bridge = registerPlugin<ListeningBridge & HeardBridge>("SaviPlayback");
  const currentOwner = () => {
    try {
      return live && accountSubject(api.token) === owner ? owner : null;
    } catch {
      return null;
    }
  };
  const sync = listeningSync(bridge, currentOwner, async (payload) => {
    // Preserve the native journal if durable WebView storage is unavailable.
    if (typeof indexedDB === "undefined")
      throw Error("Activity storage unavailable");
    await queue.enqueue("session", payload, {
      id: payload.id,
      ts: payload.createdAtMs,
    });
  });
  const syncHeard = heardSync(bridge, currentOwner, async (payload) => {
    if (typeof indexedDB === "undefined")
      throw Error("Activity storage unavailable");
    await queue.enqueue(
      "heardText",
      { ...payload, requireReceipt: true },
      { id: payload.eventId, ts: payload.occurredAtMs },
    );
  });
  let checkedAt = -Infinity;
  let supported = import.meta.env.VITE_SAVI_MOBILE_QA === "1";
  let checking: Promise<boolean> | null = null;
  const receiptSupport = (): Promise<boolean> => {
    if (!currentOwner()) return Promise.resolve(false);
    if (import.meta.env.VITE_SAVI_MOBILE_QA === "1")
      return Promise.resolve(true);
    if (checking) return checking;
    if (Date.now() - checkedAt < 300_000) return Promise.resolve(supported);
    checking = api
      .getJson<{ capabilities?: { heardOnceV1?: boolean } }>("/v2/info")
      .then(
        (info) =>
          (supported =
            !!currentOwner() && info.capabilities?.heardOnceV1 === true),
      )
      .catch(() => (supported = false))
      .finally(() => {
        checkedAt = Date.now();
        checking = null;
      });
    return checking;
  };
  const reconcile = () =>
    void Promise.allSettled([
      sync(),
      nativeHeard
        ? receiptSupport().then((ok) =>
            ok && currentOwner() ? syncHeard() : undefined,
          )
        : Promise.resolve(),
    ])
      .then(() => {
        if (currentOwner()) drainSoon();
      })
      .catch(() => {
        // Offline/account changes/storage errors retain the native journal.
      });
  const foreground = () => {
    if (!document.hidden) reconcile();
  };
  window.addEventListener("online", reconcile);
  document.addEventListener("visibilitychange", foreground);
  const timer = window.setInterval(reconcile, 15_000);
  reconcile();
  return () => {
    live = false;
    window.clearInterval(timer);
    window.removeEventListener("online", reconcile);
    document.removeEventListener("visibilitychange", foreground);
  };
}
