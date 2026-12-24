import { describe, expect, it } from "vitest";

describe("full-screen player viewport", () => {
  it(
    "keeps long episode titles from widening the native player beyond the " +
      "screen",
    async () => {
      const { readFileSync } = await import("node:fs");
      const mobileStyles = readFileSync(
        new URL("./style.css", import.meta.url),
        "utf8",
      );
      expect(mobileStyles).toMatch(
        /#root\s*>\s*\.app\s*\{[^}]*width:\s*100%;[^}]*min-width:\s*0;/s,
      );
    },
  );

  it(
    "uses the native root's available height instead of adding a second " +
      "viewport",
    async () => {
      // Vitest runs in Node and can inspect the stylesheet that ships with the
      // native shell without bringing a browser-specific CSS parser into this
      // test.
      const { readFileSync } = await import("node:fs");
      const mobileStyles = readFileSync(
        new URL("./style.css", import.meta.url),
        "utf8",
      );
      expect(mobileStyles).toMatch(
        new RegExp(
          /#root\s*>\s*\.app\s*\{[^}]*flex:\s*1;/.source +
            /[^}]*min-height:\s*0;[^}]*height:\s*auto;/.source,
          "s",
        ),
      );
    },
  );

  it(
    "constrains the app shell to the " + "native root below the status bar",
    async () => {
      const { readFileSync } = await import("node:fs");
      const mobileStyles = readFileSync(
        new URL("./style.css", import.meta.url),
        "utf8",
      );
      const appSource = readFileSync(
        new URL("../../../packages/ui/src/App.tsx", import.meta.url),
        "utf8",
      );
      const qaSource = readFileSync(
        new URL("./qa.tsx", import.meta.url),
        "utf8",
      );

      expect(appSource).toContain(
        'className={fullBleed ? "app" : "app-shell-host"}',
      );
      // QA must exercise the production full-screen shell, not AppShell's
      // already width-constrained content pane, which masked this regression.
      expect(qaSource.replace(/\s+/g, "")).toContain(
        'tab==="player"?(<divclassName="app"><PlayerSample/></div>',
      );
      expect(mobileStyles).toContain(
        "#root > .app-shell-host > div.h-\\[100dvh\\]",
      );
    },
  );
});
