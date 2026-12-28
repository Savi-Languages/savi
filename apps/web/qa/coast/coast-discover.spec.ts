import { expect, test } from "@playwright/test";

test("Forecasts keeps search steady and returns to the filtered list", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastAccount&savedPicks" +
      "&coastForecast",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(page.getByRole("heading", { name: "Discover" })).toBeVisible();
  await expect(nav.getByRole("button", { name: "Discover" })).toHaveCount(0);
  await button("Forecasts").click();
  await expect(page.locator(".simulation-summary")).toHaveCount(1);
  await button("Sort and filter").click();
  await page.getByRole("slider", { name: /Minimum gains/ }).fill("45");
  await button("Show results").click();
  await expect(page.getByText("0 of 1 shown")).toBeVisible();

  const add = button("New forecast");
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Find a title" });
  const category = dialog.getByRole("group", { name: "Search category" });
  await category.getByRole("button", { name: "Movies" }).click();
  await expect(dialog.getByLabel("Film name")).toBeVisible();
  await category.getByRole("button", { name: "Shows" }).click();
  const search = dialog.getByLabel("Show name");
  const before = await search.boundingBox();
  await search.fill("夕暮れ");
  const after = await search.boundingBox();
  expect(Math.abs(after!.y - before!.y)).toBeLessThan(4);
  await search.press("Enter");
  await expect(dialog.getByText("Search results")).toBeVisible();
  await expect(dialog.getByText("夕暮れの灯台")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page.getByText("0 of 1 shown")).toBeVisible();
  await button("Clear filters").click();
  await expect(page.locator(".simulation-summary")).toHaveCount(1);
  await expect(button("How forecasts work")).toBeVisible();
  await page.locator(".simulation-summary").click();
  const modes = page.getByRole("button", { name: /^(Show )?table$/i });
  await expect(modes).toHaveCount(1);
  await button("Table").click();
  const table = page.getByRole("table", {
    name: "Words gained by frequency rank",
  });
  await expect(table.locator("tbody td")).toHaveText(["5", "0", "10"]);
  await button("Chart").click();
  await expect(table).toBeHidden();
  await button("Remove forecast").click();
  await button("Keep").click();
  await expect(page.getByText("Expected gain").first()).toBeVisible();
  await button("Remove forecast").click();
  await button("Remove").click();
  await expect(page.getByText("No shows yet")).toBeVisible();
});

test("local picks explain missing measurements and retain hidden titles", async ({
  page,
}, info) => {
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastAccount&savedPicks",
  );
  await page.getByText("Filter picks", { exact: true }).click();
  const search = page.getByLabel("Title, topic or author");
  await search.fill("missing-title-xyz");
  await expect(
    page.getByText("No more titles in this selection."),
  ).toBeVisible();
  await page.getByLabel("Maximum duration").selectOption("5");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByLabel("Maximum duration")).toHaveValue("");
  await page.screenshot({
    path: info.outputPath("picks.png"),
    animations: "disabled",
  });
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  await page.goto(
    "/qa/reading.html?shows&library&coastHome&coastAccount&savedPicks",
  );
  await page.getByRole("button", { name: "Show hidden titles" }).click();
  await expect(
    page.getByRole("button", { name: "Hide", exact: true }),
  ).toBeVisible();
});
