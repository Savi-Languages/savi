import { expect, test } from "@playwright/test";

test("episode options share timer and speed with the player", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?shows&wordDialog=episode&report&coastHome");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Listen").click();
  await button("Player settings").click();
  const menu = page.getByRole("dialog", { name: "Player settings" });
  const transcriptDisplay = menu.getByText("Transcript display", {
    exact: true,
  });
  await transcriptDisplay.click();
  const tools = menu.getByRole("switch", { name: "Word tools" });
  await tools.uncheck();
  await tools.check();
  const highlights = menu.getByRole("checkbox", {
    name: "Highlight listening targets",
  });
  await highlights.uncheck();
  await menu.getByText("Speed and repeat").click();
  await menu
    .getByRole("combobox", { name: "Playback speed" })
    .selectOption("1.25");
  await expect(
    menu.getByRole("button", { name: "Repeat this line" }),
  ).toBeVisible();
  await menu.getByText("Speed and repeat").click();
  await menu.getByRole("button", { name: "Sleep timer", exact: true }).click();
  await menu.getByRole("button", { name: "15 min", exact: true }).click();
  await menu.getByRole("button", { name: /Save or study this line/ }).click();
  await expect(button("Replay this sentence")).toBeVisible();
  await button("Return to audio").click();
  await expect(
    page.getByRole("button", { name: /Playback speed 1.25/ }),
  ).toBeVisible();
  await page.getByRole("button", { name: /Sleep timer: / }).click();
  await button("Cancel timer").click();
  await button("Player settings").click();
  await transcriptDisplay.click();
  await expect(highlights).not.toBeChecked();
  await expect(
    menu.getByRole("button", { name: "Sleep timer", exact: true }),
  ).toBeVisible();
});

test(
  "numbered shows start at episode " + "one and mark saved listening time",
  async ({ page }) => {
    await page.goto(
      "/qa/reading.html?shows&library&coastListen&" +
        "coastReader&coastShelf&coastEpisodeProgress",
    );
    await page
      .getByRole("button", { name: /海辺の手紙/ })
      .first()
      .click();
    const rows = page.locator(".coast-episode");
    await expect(rows).toHaveCount(3);
    await expect(rows.first()).toContainText("夕暮れの灯台");
    await expect(rows.nth(1)).toContainText("北へ向かう列車");
    await expect(rows.first()).toContainText("0:38 left");
    await expect(rows.first().getByRole("progressbar")).toHaveAttribute(
      "value",
      "4000",
    );
    await expect(rows.nth(1).getByRole("progressbar")).toHaveCount(0);
  },
);
