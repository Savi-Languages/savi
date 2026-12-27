import { writeFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { compareChoice } from "./coast-reference";

const limit = 0.001;
test("Coast Studio • Library and Stats visual states", async ({
  page,
}, info) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/qa/reading.html?shows&library");
  const main = page.getByRole("navigation", { name: "Main" });
  const shelf = page.getByRole("group", { name: "Library", exact: true });
  const stats = page.getByRole("navigation", { name: "Stats sections" });
  for (const id of ["shows", "books", "stats", "vocabulary", "saved"]) {
    const library = id === "shows" || id === "books";
    const group = library ? shelf : stats;
    if (id === "stats")
      await main.getByRole("button", { name: "Stats" }).click();
    const selected =
      id === "saved" ? 2 : Number(id === "books" || id === "vocabulary");
    const buttons = group.getByRole("button");
    await expect(buttons).toHaveCount(library ? 2 : 3);
    if (selected) await buttons.nth(selected).click();
    await expect(buttons.nth(selected)).toHaveAttribute(
      library ? "aria-pressed" : "aria-current",
      "true",
    );
    await page.mouse.move(0, 0);
    await expect(group).toBeInViewport({ ratio: 1 });
    expect(
      await buttons
        .nth(selected)
        .evaluate((el) => getComputedStyle(el, "::after").height),
    ).toBe("48px");
    for (const theme of ["light", "dark"]) {
      await group.evaluate(
        (el, t) => el.closest("#device")!.setAttribute("data-theme", t),
        theme,
      );
      const result = await compareChoice(group, {
        library,
        selected,
        dark: theme === "dark",
      });
      const name = id + "-" + theme;
      console.log(name, result.changed, (100 * result.ratio).toFixed(3) + "%");
      if (result.ratio > limit || process.env.SOAK_VISUAL_EVIDENCE) {
        for (const key of ["actual", "expected", "diff"] as const) {
          const file = info.outputPath(name + "-" + key + ".png");
          writeFileSync(file, result[key]);
          await info.attach(name + "-" + key, {
            path: file,
            contentType: "image/png",
          });
        }
      }
      expect.soft(result.ratio, name).toBeLessThanOrEqual(limit);
    }
  }
});
