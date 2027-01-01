import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

import { defineConfig } from "vite";
import { readingDictionaryPlugin } from "./qa/reading-dictionary-plugin";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { clientNotices } from "../../scripts/client-notices.mjs";

// The deploy an event came from. Same reasoning as the desktop host's config:
// without it, "which build broke this?" has no answer. Only the version here —
// platform and architecture are the browser's to report, and PostHog's
// autocapture already does, whereas a desktop bundle's arch it cannot see.
const appVersion: string = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
).version;

// Dev mirrors production's topology: in prod, Firebase Hosting rewrites /v2/**
// same-origin to Cloud Run; in dev, Vite proxies /v2 the same way — to a LOCAL
// cloud (`cargo run -p savi-cloud`, port 8080) by default, or wherever
// SAVI_CLOUD_PROXY points (e.g. the deployed run.app URL). Same-origin in both
// worlds, so the cloud's CORS allowlist (Firebase origins only) never applies
// and VITE_SAVI_API_URL stays unset.
const cloudProxy = process.env.SAVI_CLOUD_PROXY ?? "http://localhost:8080";

const localDictionary = process.env.SAVI_READING_DICTIONARY === "1";
export default defineConfig({
  // Starting the dictionary preview must not invalidate a running web app's
  // dependency cache and reload its current page.
  cacheDir: localDictionary ? "node_modules/.vite-reading" : undefined,
  // Include the mobile import worker in the QA dependency scan. Discovering
  // its SQLite dependencies on file selection reloads the Settings route.
  optimizeDeps: process.env.SAVI_QA_PORT
    ? {
        entries: [
          "index.html",
          "qa/*.html",
          "../mobile/src/ankiCollection.worker.ts",
        ],
      }
    : undefined,
  resolve: {
    alias: {
      "@ui": fileURLToPath(new URL("../../packages/ui/src", import.meta.url)),
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    clientNotices(),
    ...(localDictionary ? [readingDictionaryPlugin()] : []),
  ],
  build: { manifest: true },

  define: {
    __SAVI_VERSION__: JSON.stringify(appVersion),
    "import.meta.env.VITE_READING_DICTIONARY": JSON.stringify(
      localDictionary ? "local" : "fixture",
    ),
  },
  server: {
    port: Number(process.env.SAVI_WEB_PORT ?? 5173),
    strictPort: true,
    proxy: {
      "/v2": { target: cloudProxy, changeOrigin: true },
    },
  },
});
