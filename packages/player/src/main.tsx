import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("#root element missing from index.html");

createRoot(rootEl).render(<App />);

// Offline service worker — PROD builds only (`pnpm dev` doesn't emit sw.js,
// and a SW caching dev-server modules would only cause confusion). Classic
// script registration (no {type:"module"}): dist/sw.js is a self-contained
// IIFE — see vite.sw.config.ts.
if (import.meta.env.PROD && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("/sw.js")
      .then((registration) => {
        // Update-prompt pattern: a new SW installs and WAITS. For now the
        // "prompt" is a console hint; a UI affordance can later post
        // SKIP_WAITING to registration.waiting to apply it immediately.
        registration.addEventListener("updatefound", () => {
          const next = registration.installing;
          if (!next) return;
          next.addEventListener("statechange", () => {
            if (next.state === "installed" && navigator.serviceWorker.controller) {
              console.log(
                "[savi] update downloaded — it activates after all tabs close, " +
                  'or run: navigator.serviceWorker.getRegistration().then(r => r.waiting?.postMessage({type:"SKIP_WAITING"}))',
              );
            }
          });
        });
      })
      .catch((err: unknown) => {
        console.warn("[savi] service worker registration failed", err);
      });

    // When a waiting SW is told to SKIP_WAITING it takes control; reload so
    // the page runs the matching shell version.
    let refreshing = false;
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (refreshing) return;
      refreshing = true;
      window.location.reload();
    });
  });
}
