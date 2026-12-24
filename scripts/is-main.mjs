// "Was this file run directly?", correctly on Windows.
//
// Every CLI in this directory needs the check, and the obvious spelling is
// wrong on exactly one platform:
//
//   import.meta.url === `file://${process.argv[1]}`
//
// On POSIX that happens to work — `file://` + `/Users/x/s.mjs` really is
// `file:///Users/x/s.mjs`. On Windows `process.argv[1]` is
// `C:\dev\savi\scripts\test-all.mjs`, so the left side is
// `file:///C:/dev/savi/scripts/test-all.mjs` and the right side is
// `file://C:\dev\savi\scripts\test-all.mjs`. They never match, main() never
// runs, and the script exits 0 having done nothing — which is how `pnpm
// test` and `pnpm lint:width` reported success on Windows without running
// a single check. Reported from a real Windows session (0.77.47).
//
// The spelling below is the one `fetch-ffmpeg.mjs` has used since SV-35,
// when the Windows build was first made to work: compare REAL PATHS, not
// URLs, so the separator never enters into it. It lives in one file
// because eleven hand-copied copies are how the broken one spread.
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

/**
 * @param importMetaUrl the caller's `import.meta.url`
 * @param argv1 overridable for tests; defaults to `process.argv[1]`
 */
export function isMain(importMetaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  return fileURLToPath(importMetaUrl) === resolve(argv1);
}
