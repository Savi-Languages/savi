import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

// @savi/ui is a pure library (shared components + SDK + auth helpers), consumed
// as source by the app hosts (apps/web, apps/desktop) — it is not independently
// built or run. This config exists only for the vitest suite.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: "node",
    include: ["src/**/*.test.{ts,tsx}"],
  },
});
