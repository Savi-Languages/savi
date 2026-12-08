import { test, expect } from "@playwright/test";

test("a saved word definition and contextual translation open offline", async ({
  page,
}) => {
  // Hold real device writes briefly, as can happen when another tab is saving.
  // Reload the moment both results are visible.
  await page.addInitScript(() => {
    if (!navigator.locks) return;
    const request = navigator.locks.request.bind(navigator.locks);
    Object.defineProperty(navigator.locks, "request", {
      value: (name: string, ...args: unknown[]) => {
        if (!name.includes(":reading-study-v1:"))
          return Reflect.apply(request, navigator.locks, [name, ...args]);
        const action = args.pop() as (lock: Lock) => Promise<unknown>;
        return Reflect.apply(request, navigator.locks, [
          name,
          ...args,
          async (lock: Lock) => {
            await new Promise((resolve) => setTimeout(resolve, 700));
            return action(lock);
          },
        ]);
      },
    });
  });
  const open = async (query: string) => {
    await page.goto("/qa/reading.html" + query);
    await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
    await page
      .getByRole("button", { name: "雨 (あめ): look up", exact: true })
      .click();
    return page.getByRole("dialog", { name: "雨", exact: true });
  };
  for (const query of ["", "?studyOffline=1"]) {
    const sheet = await open(query);
    await expect(
      sheet.getByRole("listitem").filter({ hasText: /^rain$/ }),
    ).toBeVisible();
    await expect(sheet.getByLabel("Sentence translation")).toHaveText(
      "The rain stopped.",
    );
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(sheet.getByText("Export to Anki")).toHaveCount(0);
  }
});

test("the word sheet plays both word and sentence audio", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "雨 (あめ): look up", exact: true })
    .click();
  const sheet = page.getByRole("dialog", { name: "雨", exact: true });
  for (const name of ["Play word", "Play sentence"]) {
    await sheet.getByRole("button", { name, exact: true }).click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime),
      )
      .toBeGreaterThan(0);
  }
});
