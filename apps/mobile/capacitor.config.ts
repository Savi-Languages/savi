import type { CapacitorConfig } from "@capacitor/cli";

// The native companion shell: Capacitor wrapping the SAME @savi/web build the
// browser gets (webdist/ is a mobile-flavored `vite build` of apps/web — see
// build:web). The phone is a PLAYER — review, stats, re-listen from Drive —
// never a capture device (OS-forbidden; see CLAUDE.md). No UI code lives here
// on purpose: @savi/ui stays the single source of truth across desktop, web,
// and this shell.
const config: CapacitorConfig = {
  appId: "dev.leoncao.savi.mobile",
  appName: "Savi",
  webDir: "webdist",
  plugins: {
    // Route the webview's fetch through native HTTP, the way the desktop
    // routes through Tauri's Rust fetch: inside capacitor://localhost there is
    // no same-origin /v2 proxy (that's a Firebase Hosting rewrite), and the
    // cloud's CORS allowlist is Firebase origins only. Productization note:
    // the cleaner fix is adding this shell's origin to the cloud allowlist
    // and turning this off.
    CapacitorHttp: { enabled: true },
  },
};

export default config;
