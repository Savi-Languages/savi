import { contrast } from "./contrast";
import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// References come only from the approved Studio HTML in review mode.
// Pin the host rasterizer and fonts for a full-frame pixel comparison.
test("Android Coast screens match Studio at 412 by 892", async ({
  page,
}, info) => {
  test.skip(
    info.project.name !== "desktop" || process.platform !== "win32",
    "References were rendered in Windows Chromium",
  );
  await page.setViewportSize({ width: 1100, height: 1100 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const id of ["home", "shows", "reader", "answer", "stats"]) {
    await page.goto("about:blank");
    await page.goto("/qa/coast-five.html?review#" + id);
    await page.addStyleTag({
      content:
        "#root {width:412px;height:892px;position:absolute;" +
        "top:135px;left:344px}",
    });
    const screen = page.locator("#device");
    await expect(screen).toHaveAttribute("data-id", id);
    await page.evaluate(() => document.fonts.ready);
    const actual = await screen.screenshot({ scale: "css" });
    const ref = new URL("./studio-android/" + id + ".png", import.meta.url);
    const reference = readFileSync(fileURLToPath(ref));
    const differences = await page.evaluate(
      async ([a, b]) => {
        const canvas = document.createElement("canvas");
        canvas.width = 412;
        canvas.height = 892;
        const ctx = canvas.getContext("2d")!;
        async function pixels(encoded: string) {
          const image = new Image();
          image.src = "data:image/png;base64," + encoded;
          await image.decode();
          if (image.width !== 412 || image.height !== 892) {
            throw Error("Unexpected Android frame size");
          }
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, 412, 892).data;
        }
        const x = await pixels(a),
          y = await pixels(b);
        let changes = 0;
        for (let i = 0; i < x.length; i += 4) {
          const delta = Math.max(
            Math.abs(x[i] - y[i]),
            Math.abs(x[i + 1] - y[i + 1]),
            Math.abs(x[i + 2] - y[i + 2]),
          );
          // Chromium can antialias the curved device bezel differently.
          const col = (i / 4) % 412;
          const bezel = i / 4 >= 412 * 862 && (col < 30 || col >= 382);
          if (delta > (bezel ? 7 : 0)) changes++;
        }
        return changes;
      },
      [actual.toString("base64"), reference.toString("base64")],
    );
    if (differences) {
      await info.attach(id, { body: actual, contentType: "image/png" });
    }
    expect.soft(differences, id).toBe(0);
  }
});

for (const theme of ["dark", "light"]) {
  test("Studio defaults keep " + theme + " text opaque", async ({ page }) => {
    const url = "/qa/coast-five.html" + (theme === "dark" ? "?night" : "");
    await page.emulateMedia({ reducedMotion: "reduce" });
    const cases = [
      ["shows", ".search input", 4.5, true],
      ["reader", ".token rt", 7, false],
      ["answer", ".rating3 small", 4.5, false],
    ] as const;
    for (const [id, selector, minimum, hint] of cases) {
      await page.goto("about:blank");
      await page.goto(url + "#" + id);
      const screen = page.locator("#device");
      await expect(screen).toHaveAttribute("data-theme", theme);
      await contrast(screen.locator(selector).first(), minimum, hint);
    }
  });
}
