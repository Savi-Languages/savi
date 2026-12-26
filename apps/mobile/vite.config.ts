import { fileURLToPath } from "node:url";
import { defineConfig, loadEnv } from "vite";
import {
  mobileApiOrigin,
  validateMobileBuildConfig,
} from "./src/buildConfig";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
export default defineConfig(({ command, mode }) => {
  const qa = process.env.VITE_SAVI_MOBILE_QA === "1";
  const env: Record<string, string | undefined> = {
    ...loadEnv(mode, "../", "VITE_"),
    ...process.env,
    VITE_SAVI_MOBILE_QA: qa ? "1" : "0",
  };
  const apiOrigin =
    command === "build"
      ? validateMobileBuildConfig(env)
      : mobileApiOrigin(env.VITE_SAVI_API_URL);
  return {
    publicDir: qa ? "public" : false,
    resolve: {
      alias: {
        "@ui": fileURLToPath(new URL("../../packages/ui/src", import.meta.url)),
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: "native-third-party-notices",
        generateBundle() {
          const source = [
            "whisper.cpp-LICENSE.txt",
            "whisper-model-LICENSE.txt",
            "fzstd-LICENSE.txt",
            "fflate-LICENSE.txt",
            "sql.js-LICENSE.txt",
          ]
            .map(
              (name) =>
                name +
                "\n\n" +
                readFileSync(
                  new URL(
                    "../../docs/mobile/licenses/" + name,
                    import.meta.url,
                  ),
                  "utf8",
                ),
            )
            .join("\n\n");
          this.emitFile({
            type: "asset",
            fileName: "THIRD_PARTY_NOTICES.txt",
            source,
          });
        },
      },
    ],
    envDir: "../",
    define: {
      "import.meta.env.VITE_SAVI_API_URL": JSON.stringify(apiOrigin),
      "import.meta.env.VITE_SAVI_MOBILE_QA": JSON.stringify(qa ? "1" : "0"),
      "import.meta.env.VITE_APP_VERSION": JSON.stringify(
        JSON.parse(
          readFileSync(new URL("./package.json", import.meta.url), "utf8"),
        ).version,
      ),
      __SAVI_VERSION__: JSON.stringify(
        JSON.parse(
          readFileSync(new URL("./package.json", import.meta.url), "utf8"),
        ).version,
      ),
    },
  };
});
