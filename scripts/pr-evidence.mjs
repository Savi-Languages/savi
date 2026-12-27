import { readFileSync } from "node:fs";
import { isMain } from "./is-main.mjs";

const assets = "https://github.com/user-attachments/assets/";
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const revision = /^[a-f0-9]{40}$/i;

export function evidence(body, head) {
  const lines = (body ?? "").replace(/<!--[\s\S]*?-->/g, "").split(/\r?\n/);
  const issues = [];
  function field(name) {
    const prefix = name + ":";
    const hits = lines.filter((line) => line.startsWith(prefix));
    return hits.length === 1 ? hits[0].slice(prefix.length).trim() : "";
  }
  if (!revision.test(head) || field("Tested commit") !== head)
    issues.push("Set Tested commit to the full current PR head SHA.");
  const url = field("Feature video");
  if (!url.startsWith(assets) || !uuid.test(url.slice(assets.length)))
    issues.push("Link one reviewed GitHub user-attachments video.");
  for (const key of ["Scope", "Checks", "Compatibility"]) {
    const value = field(key);
    if (!value || /^(?:n\/a|none|todo|pending|tbd|-|\[.*\]|<.*>)$/i.test(value))
      issues.push("Complete " + key + " or explain why it does not apply.");
  }
  return issues;
}

// Temporary approval relief for the repository administrator's own PRs.
// Use immutable GitHub IDs from the live query. Never trust PR body labels.
function inReviewWindow(pr, now) {
  return (
    Number.isFinite(now) &&
    now >= Date.parse("2026-12-24T17:45:00Z") &&
    now < Date.parse("2026-12-31T17:45:00Z") &&
    pr.author?.databaseId === 66851229 &&
    pr.author.login === "Gentle-mann" &&
    pr.baseRepository?.databaseId === 1264800895 &&
    pr.headRepository?.databaseId === 1264800895 &&
    pr.baseRefName === "main" &&
    pr.state === "OPEN" &&
    pr.isDraft === false &&
    ["REVIEW_REQUIRED", "APPROVED"].includes(pr.reviewDecision)
  );
}

export function reviewed(
  pr,
  reviews,
  { now = Date.now(), install = false } = {},
) {
  const author = pr.author?.login?.toLowerCase();
  if (!author) return false;
  // A comment or label changes updatedAt without replacing the recording.
  const edited = pr.lastEditedAt === null ? 0 : Date.parse(pr.lastEditedAt);
  if (!Number.isFinite(edited)) return false;
  const writers = pr.writers;
  if (!Array.isArray(writers?.nodes) || writers.pageInfo?.hasNextPage !== false)
    return false;
  const approvals = new Set(
    writers.nodes
      .filter((r) => r?.state === "APPROVED" && r.fullDatabaseId)
      .map((r) => String(r.fullDatabaseId)),
  );
  const latest = new Map();
  for (const r of reviews) {
    if (!["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state))
      continue;
    if (r.user?.type !== "User" || !r.user.id || !r.user.login) continue;
    if (r.user.login.toLowerCase() === author) continue;
    if (!Number.isFinite(Date.parse(r.submitted_at))) return false;
    const prev = latest.get(r.user.id);
    if (!prev || r.submitted_at >= prev.submitted_at) latest.set(r.user.id, r);
  }
  const votes = [...latest.values()];
  if (
    pr.reviewDecision === "CHANGES_REQUESTED" ||
    writers.nodes.some((r) => r?.state === "CHANGES_REQUESTED") ||
    votes.some((r) => r.state === "CHANGES_REQUESTED")
  )
    return false;
  if (install && pr.number !== 103) return false;
  if (inReviewWindow(pr, now)) return true;
  if (install && pr.reviewDecision !== "APPROVED") return false;
  return votes.some(
    (r) =>
      r.state === "APPROVED" &&
      approvals.has(String(r.id)) &&
      r.commit_id === pr.headRefOid &&
      Date.parse(r.submitted_at) > edited,
  );
}

if (isMain(import.meta.url)) {
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const pr = read(process.argv[2]);
  const reviews = read(process.argv[3]).flat();
  const issues = evidence(pr.body, pr.headRefOid);
  if (pr.headRefOid !== process.argv[4])
    issues.push("PR head changed. Validate the latest push.");
  const install = process.env.SAVI_INSTALL_POLICY === "1";
  if (!reviewed(pr, reviews, { install }))
    issues.push(
      "Resolve change requests and get approval after the last push or edit.",
    );
  for (const issue of issues) console.error(issue);
  if (issues.length) process.exitCode = 1;
}
