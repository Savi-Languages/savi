import { createRoot } from "react-dom/client";
import { api, configureArticleReader, configureYouTubePreview } from "@savi/ui";
// index.css pulls in @savi/ui/styles.css too — it has to, because the
// cascade-layer assignment that makes the two eras coexist is only
// expressible in CSS. See apps/web/src/index.css.
import "./index.css";
import App from "./App";

// The web client talks to the CLOUD. In production (Firebase Hosting), leave
// VITE_SAVI_API_URL unset so the ApiClient defaults to this origin and the
// same-origin /v2 proxy forwards to Cloud Run. For local QA against
// `cargo run -p savi-cloud`, set VITE_SAVI_API_URL=http://localhost:8080.
// Auth is a real Supabase login (App / LoginForm); the access token is mirrored
// onto the ApiClient as the bearer. ALWAYS set (or clear) the stored base URL —
// leaving a stale localStorage value in place sent requests to the wrong host.
// The daemon client stays unconfigured on web (no daemon here yet): re-listen
// views show their "not available on this device" state.
api.setBaseUrl(import.meta.env.VITE_SAVI_API_URL ?? "");
configureArticleReader(window.fetch.bind(window));
configureYouTubePreview(true);

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root element missing from index.html");

createRoot(rootEl).render(<App />);

// Register the service worker (built by vite.sw.config.ts → dist/sw.js). It
// powers offline episode playback and the /drive-audio proxy that streams the
// user's synced Drive audio with the bearer the <audio> element can't set.
//
// Production always. In dev behind dev-local.sh's flag — set by DEFAULT for
// web since 0.45.4 (`--no-sw` opts out) — because WITHOUT a service worker the
// player takes audioSource's drive-blob path (whole file, no ranges), so the
// entire drive-sw streaming path is unreachable locally. A 206 bug lived there
// undetected precisely because no local run could ever execute it.
const devServiceWorker = import.meta.env.VITE_SAVI_DEV_SW === "1";

if (
  "serviceWorker" in navigator &&
  (import.meta.env.PROD || devServiceWorker)
) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js").catch((e) => {
      console.warn("[savi] service worker registration failed", e);
    });
  });
} else if ("serviceWorker" in navigator && import.meta.env.DEV) {
  // Drop a worker left over from an earlier SW-on run. A service worker
  // outlives the session that registered it and keeps controlling the origin,
  // so without this a normal run would silently haunt every later `--no-sw`
  // one — serving cached shells and proxying /drive-audio against a stale
  // build.
  void navigator.serviceWorker
    .getRegistrations()
    .then((regs) => Promise.all(regs.map((r) => r.unregister())))
    .catch(() => {});
}
