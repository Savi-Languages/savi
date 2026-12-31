import { readFileSync } from "node:fs";

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { clientNotices } from "../../scripts/client-notices.mjs";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// Build identity, baked in so every analytics event can carry it.
//
// Without this an event says WHAT happened and nothing about WHERE, and the
// first question asked of any spike — "which release, which platform?" — has no
// answer. A run of Windows-only capture bugs was invisible in PostHog for
// exactly this reason: `all_segments_lost` fired, and nothing distinguished a
// broken build from one machine behaving oddly.
//
// `process.platform`/`process.arch` are the BUILD host's, which is the right
// answer here rather than an approximation: tauri cannot cross-compile, so the
// machine running this build is the machine the bundle runs on
// (scripts/build-desktop.mjs enforces it). The webview's own alternatives are
// worse — a user-agent string that says nothing about arm64 vs x64, or an async
// Chromium-only client-hints call that WKWebView does not implement.
// @ts-expect-error process is a nodejs global
const { platform, arch } = process;
const appVersion: string = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
).version;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss(), clientNotices()],

  define: {
    __SAVI_VERSION__: JSON.stringify(appVersion),
    __SAVI_PLATFORM__: JSON.stringify(platform),
    __SAVI_ARCH__: JSON.stringify(arch),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev`
  // or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: Number(process.env.SAVI_DESKTOP_PORT ?? 1420),
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: Number(process.env.SAVI_HMR_PORT ?? 1421),
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
