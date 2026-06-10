// Second Vite build pass: compiles src/sw.ts → dist/sw.js.
//
// WHY A SEPARATE PASS (the "lib/worker pattern", not a second rollup input):
// a second input in the main build would let Rollup hoist modules shared
// between the app and the SW (episodeCache key helpers) into a common chunk,
// putting `import` statements into sw.js — which must stay a single
// classic-script file (registered without {type:"module"}; module SWs need
// Safari 16.4+ and the iPhone is the primary target). Building the SW alone
// with `format: "iife"` guarantees a self-contained, import-free bundle by
// construction; the few duplicated helper bytes are irrelevant.
//
// ORDERING: `pnpm build` runs `vite build && vite build --config
// vite.sw.config.ts`. This pass reads the main build's manifest
// (dist/.vite/manifest.json, enabled in vite.config.ts) to inject the exact
// precache list — index.html plus every hashed asset — and derives the shell
// cache version from it, so any deploy with changed assets produces a
// byte-different sw.js (which is what triggers the browser's SW update).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = dirname(fileURLToPath(import.meta.url));

interface ManifestChunk {
  file: string;
  css?: string[];
  assets?: string[];
}

function precacheManifest(): string[] {
  const manifestPath = resolve(here, "dist/.vite/manifest.json");
  let raw: string;
  try {
    raw = readFileSync(manifestPath, "utf8");
  } catch (e) {
    throw new Error(
      `vite.sw.config.ts: ${manifestPath} not found — run the main \`vite build\` first ` +
        `(pnpm build runs both passes in order). (${String(e)})`,
    );
  }
  const manifest = JSON.parse(raw) as Record<string, ManifestChunk>;
  const urls = new Set<string>(["/"]);
  for (const chunk of Object.values(manifest)) {
    if (chunk.file.endsWith(".html")) continue; // index.html is precached as "/"
    urls.add("/" + chunk.file);
    for (const css of chunk.css ?? []) urls.add("/" + css);
    for (const asset of chunk.assets ?? []) urls.add("/" + asset);
  }
  // public/ files are copied verbatim and never appear in the manifest.
  urls.add("/manifest.json");
  urls.add("/icon.svg");
  return [...urls].sort();
}

const precache = precacheManifest();
const version = createHash("sha256").update(JSON.stringify(precache)).digest("hex").slice(0, 8);

export default defineConfig({
  define: {
    __PRECACHE_MANIFEST__: JSON.stringify(precache),
    __SW_VERSION__: JSON.stringify(version),
  },
  build: {
    outDir: "dist",
    emptyOutDir: false, // the main pass already populated dist/
    copyPublicDir: false,
    rollupOptions: {
      input: resolve(here, "src/sw.ts"),
      output: {
        // Single classic-script file at the dist root → SW scope "/".
        format: "iife",
        entryFileNames: "sw.js",
        inlineDynamicImports: true,
      },
    },
  },
});
