// Local, trusted probes only. All runs use the same Node process.
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { faults, withSnapshots } from "./packets.mjs";
import { runProbes } from "./probe-runner.mjs";

export function score(runs) {
  const names = runs.before.map((t) => t.name);
  for (const label of ["before", "repeat", "after", ...faults]) {
    const rows = runs[label];
    if (
      rows?.length !== names.length ||
      rows.some((test, i) => test.name !== names[i])
    )
      throw Error("Changing test registration in " + label);
  }
  const invalid = [];
  const hits = Object.fromEntries(faults.map((id) => [id, []]));
  for (const [i, name] of names.entries()) {
    if (
      runs.before[i].status !== "pass" ||
      runs.repeat[i].status !== "pass" ||
      Object.values(runs).some((r) => r[i].status === "timeout")
    ) {
      invalid.push(name);
      continue;
    }
    if (runs.after[i].status !== "fail") continue;
    for (const fault of faults) {
      if (runs[fault][i].status === "fail") hits[fault].push(name);
    }
  }
  const missed = faults.filter((id) => !hits[id].length);
  return {
    caught: faults.length - missed.length,
    total: faults.length,
    hits,
    missed,
    invalid,
  };
}

export async function grade(probes) {
  return withSnapshots(async (dir) => {
    const runs = {};
    for (const label of ["before", "repeat", "after", ...faults]) {
      const card = join(dir, label === "repeat" ? "before" : label);
      const url = pathToFileURL(probes);
      url.searchParams.set("run", label);
      const { default: register } = await import(url.href);
      const rows = await runProbes(card, register);
      if (!rows.length) throw Error("No probes");
      runs[label] = rows;
    }
    return { ...score(runs), runs };
  });
}

if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  if (!process.argv[2]) throw Error("Supply a probes.mjs path");
  console.log(JSON.stringify(await grade(resolve(process.argv[2])), null, 2));
}
