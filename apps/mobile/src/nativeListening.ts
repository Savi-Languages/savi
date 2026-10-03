import { Capacitor, registerPlugin } from "@capacitor/core";
import { api, queue, drainSoon } from "../../../packages/ui/src/lib/instances";
import { accountSubject } from "../../../packages/ui/src/lib/accountSubject";
import { configureNativeListeningTime } from "../../../packages/ui/src/lib/playbackElement";
import { listeningSync, type ListeningBridge } from "./listeningSync";

configureNativeListeningTime(Capacitor.getPlatform()==="android");

/** Mounted only behind AuthGate and account-cache readiness, outside the player
 * page. Never drain activity before the existing consent/account gates load. */
export function installNativeListening(owner: string): () => void {
  if(Capacitor.getPlatform()!=="android") return () => {};
  let live=true;
  const bridge=registerPlugin<ListeningBridge>("SaviPlayback");
  const currentOwner=()=>{
    try {return live && accountSubject(api.token)===owner ? owner : null;}
    catch {return null;}
  };
  const sync=listeningSync(bridge,currentOwner,async payload=>{
    // Preserve the native journal if durable WebView storage is unavailable.
    if(typeof indexedDB === "undefined") throw Error("Activity storage unavailable");
    await queue.enqueue("session",payload,{id:payload.id,ts:payload.createdAtMs});
  });
  const reconcile=()=>void sync().then(()=>{if(currentOwner()) drainSoon();}).catch(()=>{
    // Offline/account changes/storage errors retain the native journal.
  });
  const foreground=()=>{if(!document.hidden) reconcile();};
  window.addEventListener("online",reconcile);
  document.addEventListener("visibilitychange",foreground);
  const timer=window.setInterval(reconcile,15_000);
  reconcile();
  return ()=>{
    live=false;
    window.clearInterval(timer);
    window.removeEventListener("online",reconcile);
    document.removeEventListener("visibilitychange",foreground);
  };
}
