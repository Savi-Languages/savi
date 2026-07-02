import React from "react";
import ReactDOM from "react-dom/client";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { api } from "@savi/ui";
import "@savi/ui/styles.css";
import App from "./App";
import "./index.css";

// The desktop reads words from the CLOUD and drains its local daemon's outbox
// to the cloud. Both targets are cross-origin to the Tauri webview, so route
// every ApiClient request through the Tauri HTTP plugin (Rust-side fetch) — it
// bypasses webview CORS for the cloud (and the push loop reuses it for the
// daemon too). VITE_SAVI_API_URL is required (no same-origin proxy on desktop).
api.setBaseUrl(import.meta.env.VITE_SAVI_API_URL);
api.setFetchFn((input, init) => tauriFetch(input as string | URL | Request, init));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
