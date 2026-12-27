import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Manifest } from "vite";

// Second build pass: compile @savi/ui's service worker (src/sw.ts) into a
// single self-contained classic-script IIFE at dist/sw.js. No import statements
// survive in the output (registered WITHOUT {type:"module"} for iOS Safari), so
// sw.ts's deps (episodeCache, rangeResponse, driveAudioPath) are all inlined —
// which is why the SW-shared path helper is a leaf module free of app
// singletons.
//
// The two build-time constants sw.ts declares are injected here via `define`.
// SW_VERSION busts the shell cache on deploy; keep the precache minimal (the
// SPA shell) — the SW's real jobs are the /drive-audio proxy + episode cache.
const swVersion = process.env.SW_VERSION ?? String(Date.now());

// Normally dist/ (the deployed build). `SW_OUT_DIR=public` puts it where Vite's
// DEV server serves it from the root, which is how `dev-local.sh --sw` gets a
// real service worker in front of a dev session — the only way to exercise the
// /drive-audio proxy locally, since that path exists nowhere else.
const outDir = process.env.SW_OUT_DIR ?? "dist";

// The first page loads its JS and CSS before the worker takes control.
// Precache the entry and its static imports so that visit is enough to
// reopen the app offline. Vite dev serves source files without a manifest.
function shellFiles(): string[] {
  if (outDir === "public") return ["/"];
  const manifest: Manifest = JSON.parse(
    readFileSync(
      new URL("./dist/.vite/manifest.json", import.meta.url),
      "utf8",
    ),
  );
  const files = new Set(["/"]);
  const visit = (key: string) => {
    const entry = manifest[key];
    if (files.has("/" + entry.file)) return;
    files.add("/" + entry.file);
    for (const file of [...(entry.css ?? []), ...(entry.assets ?? [])]) {
      files.add("/" + file);
    }
    for (const dependency of entry.imports ?? []) visit(dependency);
  };
  visit("index.html");
  return [...files];
}

export default defineConfig({
  define: {
    __PRECACHE_MANIFEST__: JSON.stringify(shellFiles()),
    __SW_VERSION__: JSON.stringify(swVersion),
  },
  build: {
    outDir,
    // the main build already populated dist/ — don't wipe it
    emptyOutDir: false,
    rollupOptions: {
      input: fileURLToPath(
        new URL("../../packages/ui/src/sw.ts", import.meta.url),
      ),
      output: {
        entryFileNames: "sw.js",
        format: "iife",
        inlineDynamicImports: true,
      },
    },
  },
});
