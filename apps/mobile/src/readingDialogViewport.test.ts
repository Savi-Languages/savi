import { expect, it } from "vitest";

it(
  "keeps compact reading sheets out of the full-height native dialog " +
    "override",
  async () => {
    const { readFileSync } = await import("node:fs");
    const mobileStyles = readFileSync(
      new URL("./style.css", import.meta.url),
      "utf8",
    );

    expect(mobileStyles).toContain(
      "html .reading-dialog:not(.reading-dialog-sheet)",
    );
    expect(mobileStyles).not.toMatch(/html\s+\.reading-dialog\s*\{/);
  },
);
