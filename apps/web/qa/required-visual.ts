import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

// Check actual results. A renamed directory should be harmless, a filtered,
// skipped or empty suite should fail preflight.
export default class RequiredVisual implements Reporter {
  private passed = new Set<string>();

  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status !== "passed") return;
    const project = test.parent.project()?.name;
    const file = test.location.file.split(/[\\/]/).pop();
    const key = project + "/" + file;
    this.passed.add(key);
    for (const mode of ["light", "dark"]) {
      if (
        test
          .titlePath()
          .some(
            (part) =>
              part.includes("Contrast in " + mode) ||
              part.includes("defaults keep " + mode),
          )
      )
        this.passed.add(key + "/" + mode);
    }
  }

  async onEnd() {
    const required = ["coast.visual.spec.ts"];
    for (const mode of ["light", "dark"])
      for (const suite of ["coast-five", "contrast"])
        required.push(suite + ".spec.ts/" + mode);
    const missing = ["small-phone", "desktop"]
      .flatMap((project) => required.map((name) => project + "/" + name))
      .filter((item) => !this.passed.has(item));
    if (missing.length) {
      console.error("Missing visual coverage", missing);
      return { status: "failed" as const };
    }
  }
}
