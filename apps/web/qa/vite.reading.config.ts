// Explicit QA-only build, never used by the web release command.
import { mergeConfig } from "vite";
import { fileURLToPath } from "node:url";
import base from "../vite.config";
export default mergeConfig(base, {
  build: {
    outDir: "../../.test-runtime/mobile-review/show-reading-ui",
    rollupOptions: {
      input: fileURLToPath(new URL("./reading.html", import.meta.url)),
    },
  },
});
