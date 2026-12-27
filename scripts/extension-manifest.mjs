import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkResources } from "../apps/extension/scripts/check-resources.mjs";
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
  const output = "apps/extension/extension/.output/chrome-mv3";
  verifyManifest(
    read(join(output, "manifest.json")),
    read("package.json").version,
  );
  const { scripts } = checkResources("apps/extension");
  for (const script of scripts) {
    if (!existsSync(join(output, script))) {
      throw new Error("Missing packaged page script: " + script);
    }
  }
  console.log("Verified Chrome MV3 and " + scripts.length + " page scripts");
}
