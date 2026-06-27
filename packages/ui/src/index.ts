// @savi/ui — the shared learning UI. One codebase for every host:
// - desktop webview → the local daemon (origin is the daemon)
// - web / mobile     → the cloud (set `api.setBaseUrl(<cloud-url>)` first)
//
// A host configures the backend on the shared `api` singleton before rendering
// <App/>, then mounts it. The standalone dev entry (src/main.tsx) still runs
// this package on its own via `pnpm --filter @savi/ui dev`.

export { default as App } from "./App";
// Individual views, so a host can compose a subset. The web/mobile shell uses
// the review-focused views (cloud-served); the desktop uses the full App
// (local daemon, with episode audio).
export { default as WordsView } from "./views/WordsView";
export { api, drainSoon } from "./lib/instances";
export { ApiClient } from "./lib/api";
export type * from "./lib/types";
