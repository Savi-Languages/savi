import assert from "node:assert/strict";
import test from "node:test";
import { verifyManifest } from "./extension-manifest.mjs";

test("the browser package must match the numeric Savi release", () => {
  const built = { manifest_version: 3, version: "1.2.3" };
  verifyManifest(built, "1.2.3");
  verifyManifest(built, "1.2.3-rc.1");
  assert.throws(() => verifyManifest(built, "1.2.4"), /differs/);
  assert.throws(() => verifyManifest({}, "1.2.3"), /differs/);
  assert.throws(
    () => verifyManifest({ ...built, manifest_version: 2 }, "1.2.3"),
    /MV3/,
  );
});
