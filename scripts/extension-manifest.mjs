import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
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

export function verifyPublicFiles(root, output) {
  for (const dir of ["asbplayer-locales", "assets", "page-favicons"]) {
    const source = join(root, "public", dir);
    // A Windows file lookup alone accepts the wrong case in a package.
    const names = new Set(readdirSync(join(output, dir), { recursive: true }));
    for (const name of readdirSync(source, { recursive: true })) {
      const file = join(dir, name);
      const original = join(source, name);
      if (!statSync(original).isFile()) continue;
      const target = join(output, file);
      if (
        !names.has(name) ||
        !readFileSync(original).equals(readFileSync(target))
      ) {
        throw new Error("Missing or modified browser resource: " + file);
      }
    }
  }
}

if (isMain(import.meta.url)) {
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const output = "apps/extension/.output/chrome-mv3";
  verifyPublicFiles("apps/extension", output);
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
