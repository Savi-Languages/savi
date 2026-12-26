import { getIdentifier } from "@tauri-apps/api/app";
import { desktopBackend } from "./backend";
import React from "react";
import ReactDOM from "react-dom/client";
import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { api, daemonApi, drive } from "@savi/ui";
// index.css pulls in @savi/ui/styles.css too — it has to, because the
// cascade-layer assignment that makes the two eras coexist is only
// expressible in CSS. See apps/web/src/index.css.
import "./index.css";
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
  // `?? ""` as on web (apps/web/src/main.tsx): an unset VITE_SAVI_API_URL is
  // `undefined`, setBaseUrl does `url.trim()`, and the throw would reject
  // boot() before the render below — leaving an empty #root on a near-black
  // body, and hiding App.tsx's "Missing Supabase config" message behind a blank
  // window.
  api.setBaseUrl(
    desktopBackend(
      await getIdentifier(),
      import.meta.env.VITE_SAVI_API_URL ?? "",
    ),
  );
  api.setFetchFn(tauriHttp);
  daemonApi.setFetchFn(tauriHttp);
  // Drive listing and media reads go Rust-side too (googleapis.com is on the
  // Tauri HTTP allowlist): a cross-origin media response hides Content-Range
  // from the page, which range reads depend on, and the plugin's response
  // bodies come back as bytes, so reads cost nothing extra here.
  drive.setFetchFn(tauriHttp);
  // Except uploads, whose bodies are whole episodes: the plugin sends a body
  // to Rust as a JSON array of numbers, and building that froze the webview.
  // Google answers CORS for the webview's origin; drive.ts falls back to the
  // plugin if it ever does not.
  drive.setUploadFetchFn((input, init) => window.fetch(input, init));
  try {
    const info = await invoke<ServerInfo>("get_server_info");
    daemonApi.setBaseUrl(info.url);
    // LAN token as the bearer until sign-in provisions account trust and
    // swaps in the Supabase JWT (daemon-auth.ts); it stays on mediaToken
    // permanently — <audio> ?token= URLs accept only the LAN token.
    daemonApi.setToken(info.token);
    daemonApi.setMediaToken(info.token);
    const configured = await invoke<boolean>("sync_configure_cloud_base", {
      cloudBase: api.baseUrl,
    });
    if (!configured)
      console.warn("[savi] desktop sync destination was not registered");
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
