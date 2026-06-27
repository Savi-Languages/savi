import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    // dist/.vite/manifest.json feeds the service-worker build pass
    // (vite.sw.config.ts) the exact precache list of hashed assets.
    manifest: true,
  },
  server: {
    // Reachable from the phone during LAN dev (`pnpm dev -- --host` also works).
    host: true,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
