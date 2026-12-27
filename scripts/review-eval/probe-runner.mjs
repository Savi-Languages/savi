// Run trusted, local reviewer probes. One failed test is one observation.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const modules = [
  "readingMarks",
  "readingExpression",
  "readingTextSelection",
  "sidecarSync",
];

export async function runProbes(folder, probes, extra = {}) {
  const api = { ...extra };
  for (const name of modules) {
    const file = resolve(folder, name + ".ts");
    Object.assign(api, await import(pathToFileURL(file).href));
  }
  const tests = new Map();
  const test = (name, fn) => {
    if (!name || tests.has(name) || typeof fn !== "function")
      throw Error("Invalid probe " + name);
    tests.set(name, fn);
  };
  await probes({ test, assert, ...api });
  const rows = [];
  for (const [name, fn] of tests) {
    const timeout = Error("Probe did not finish");
    let timer;
    try {
      await Promise.race([
        Promise.resolve().then(fn),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(timeout), 3000);
        }),
      ]);
      rows.push({ name, status: "pass" });
    } catch (error) {
      rows.push({
        name,
        status: error === timeout ? "timeout" : "fail",
        error: String(error).slice(0, 400),
      });
    } finally {
      clearTimeout(timer);
    }
  }
  return rows;
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  const [snapshot, file = "probes.mjs", driver] = process.argv.slice(2);
  if (!snapshot) throw Error("Supply a snapshot directory");
  const { default: probes } = await import(pathToFileURL(resolve(file)).href);
  const extra = driver ? await import(pathToFileURL(resolve(driver)).href) : {};
  const rows = await runProbes(snapshot, probes, extra);
  console.log(JSON.stringify(rows, null, 2));
  if (rows.some((row) => row.status !== "pass")) process.exitCode = 1;
}
