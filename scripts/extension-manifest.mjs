import { readFileSync } from "node:fs";
import { isMain } from "./is-main.mjs";

export function verifyManifest(manifest, release) {
  const expected = release.split("-")[0];
  if (manifest.version !== expected) {
    throw new Error(
      "Browser version " + manifest.version + " differs from " + expected,
    );
  }
  if (manifest.manifest_version !== 3) {
    throw new Error("Expected a Chrome MV3 manifest");
  }
}

if (isMain(import.meta.url)) {
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const path = "asbplayer/extension/.output/chrome-mv3/manifest.json";
  verifyManifest(read(path), read("package.json").version);
}
