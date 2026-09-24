import { describe, expect, it } from "vitest";

describe("full-screen player viewport", () => {
  it("uses the native root's available height instead of adding a second viewport", async () => {
    // Vitest runs in Node and can inspect the stylesheet that ships with the
    // native shell without bringing a browser-specific CSS parser into this test.
    const { readFileSync } = await import("node:fs");
    const mobileStyles = readFileSync(new URL("./style.css", import.meta.url), "utf8");
    expect(mobileStyles).toMatch(
      /#root\s*>\s*\.app\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;[^}]*height:\s*auto;/s,
    );
  });
});
