import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveConfig } from "vite";
import { expect, it, vi } from "vitest";

// Mobile reads apps/.env. A normal web build should still use /v2 on
// its own origin. Explicit environment overrides (e.g. previews) are valid.
it("keeps the mobile endpoint out of ordinary web builds", async () => {
  const apps = mkdtempSync(join(tmpdir(), "savi-build-env-"));
  const url = "https://mobile.invalid";
  try {
    vi.stubEnv("VITE_SAVI_API_URL", undefined);
    writeFileSync(join(apps, ".env"), "VITE_SAVI_API_URL=" + url + "\n");
    for (const host of ["mobile", "web"]) {
      const root = join(apps, host);
      mkdirSync(root);
      const configFile = fileURLToPath(
        new URL("../../" + host + "/vite.config.ts", import.meta.url),
      );
      // Read the mobile envDir without invoking its packaging check, which
      // loads credentials relative to the developer's working directory.
      const config = await resolveConfig(
        { root, configFile, mode: "production", logLevel: "silent" },
        host === "mobile" ? "serve" : "build",
      );
      expect(config.env.VITE_SAVI_API_URL).toBe(
        host === "mobile" ? url : undefined,
      );
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(apps, { recursive: true });
  }
}, 30_000);
