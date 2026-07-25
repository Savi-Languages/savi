import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Dev mirrors production's topology: in prod, Firebase Hosting rewrites /v2/**
// same-origin to Cloud Run; in dev, Vite proxies /v2 the same way — to a LOCAL
// cloud (`cargo run -p savi-cloud`, port 8080) by default, or wherever
// SAVI_CLOUD_PROXY points (e.g. the deployed run.app URL). Same-origin in both
// worlds, so the cloud's CORS allowlist (Firebase origins only) never applies
// and VITE_SAVI_API_URL stays unset.
const cloudProxy = process.env.SAVI_CLOUD_PROXY ?? "http://localhost:8080";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/v2": { target: cloudProxy, changeOrigin: true },
    },
  },
});
