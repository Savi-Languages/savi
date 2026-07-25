import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { api, daemonApi, drive } from "@savi/ui";
// ORDER MATTERS. Tailwind's preflight resets button/h1/ul, and styles.css has
// its own deliberate button reset — whichever sheet lands last wins. The
// pre-SV-22 views expect theirs to, so the Tailwind entry goes FIRST.
import "./index.css";
import "@savi/ui/styles.css";
import App from "./App";

// Both clients route through the Tauri HTTP plugin (Rust-side fetch) so the
// webview's cloud AND daemon calls bypass CORS. `api` → the CLOUD (words;
// VITE_SAVI_API_URL, no same-origin proxy on desktop). `daemonApi` → the
// embedded LOCAL DAEMON (re-listen: episodes/audio/synthesis/takes), configured
// from get_server_info BEFORE first render so the episode views don't race an
// unset base URL.
const tauriHttp: typeof fetch = (input, init) =>
  tauriFetch(input as string | URL | Request, init);

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

async function boot(): Promise<void> {
  api.setBaseUrl(import.meta.env.VITE_SAVI_API_URL);
  api.setFetchFn(tauriHttp);
  daemonApi.setFetchFn(tauriHttp);
  // Drive uploads/listing go Rust-side too (googleapis.com is on the Tauri HTTP
  // allowlist); the webview's fetch would be blocked by the CSP/allowlist.
  drive.setFetchFn(tauriHttp);
  try {
    const info = await invoke<ServerInfo>("get_server_info");
    daemonApi.setBaseUrl(info.url);
    // LAN token as the bearer until sign-in provisions account trust and
    // swaps in the Supabase JWT (daemon-auth.ts); it stays on mediaToken
    // permanently — <audio> ?token= URLs accept only the LAN token.
    daemonApi.setToken(info.token);
    daemonApi.setMediaToken(info.token);
  } catch (e) {
    console.warn("[savi] embedded daemon not reachable at startup", e);
  }
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void boot();
