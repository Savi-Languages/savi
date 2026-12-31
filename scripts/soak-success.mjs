import { readFileSync } from "node:fs";
import { isMain } from "./is-main.mjs";

export function requireSuccess(pages, env) {
  const { SOAK_JOB: name, SOAK_RESULT: result, HEAD_SHA: sha } = env;
  const run = Number(env.GITHUB_RUN_ID);
  const attempt = Number(env.GITHUB_RUN_ATTEMPT);
  if (!name || !sha || ![run, attempt].every(positiveId)) {
    throw Error("Missing run metadata");
  }
  if (result !== "success") throw Error(`${name} reported ${result}`);

  const jobs = pages.flatMap((page) => page.jobs);
  if (pages.some((page) => page.total_count !== jobs.length)) {
    throw Error("Incomplete job list");
  }
  const matches = jobs.filter((job) => job.name === name);
  if (!matches.length) throw Error(`Missing job: ${name}`);

  // Rerunning only failed jobs can reuse an earlier successful dependency.
  const latest = Math.max(...matches.map((job) => job.run_attempt));
  const current = matches.filter((job) => job.run_attempt === latest);
  if (current.length !== 1 || !positiveId(latest) || latest > attempt) {
    throw Error(`Ambiguous attempt for ${name}`);
  }
  const [job] = current;
  if (job.run_id !== run || job.head_sha !== sha) {
    throw Error(`${name} belongs to another run or revision`);
  }
  if (job.status !== "completed" || job.conclusion !== "success") {
    throw Error(`${name} is ${job.status} with conclusion ${job.conclusion}`);
  }
  return `${name} succeeded in run ${run}, attempt ${latest} on ${sha}`;
}

function positiveId(value) {
  return Number.isSafeInteger(value) && value > 0;
}

if (isMain(import.meta.url)) {
  const pages = JSON.parse(readFileSync(process.argv[2], "utf8"));
  console.log(requireSuccess(pages, process.env));
}
