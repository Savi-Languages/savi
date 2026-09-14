import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
export default defineConfig({
  publicDir: process.env.VITE_SAVI_MOBILE_QA === "1" ? "public" : false,
  plugins: [react(), tailwindcss()],
  envDir: "../",
  define: {
    "import.meta.env.VITE_APP_VERSION":JSON.stringify(JSON.parse(readFileSync(new URL("./package.json",import.meta.url),"utf8")).version),
    __SAVI_VERSION__: JSON.stringify(
      JSON.parse(
        readFileSync(new URL("./package.json", import.meta.url), "utf8"),
      ).version,
    ),
  },
});
