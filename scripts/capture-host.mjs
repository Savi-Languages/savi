// Only the remaining December queue uses the alternate shipping host.
// Use the runner clock, never a timestamp supplied by the PR.
const queued = new Set(["59", "74", "77", "80", "92", "94"]);
const resumeMac = Date.parse("2027-01-02T04:32:00Z");

export function captureHost(prNumber, now = Date.now()) {
  return queued.has(prNumber) && now < resumeMac
    ? "windows-latest"
    : "macos-latest";
}
