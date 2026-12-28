import { expect, test } from "@playwright/test";
test("inbox keeps links private until import", async ({
  page,
}, info) => {
  const remote: string[] = [];
  await page.route("https://example.test/**", (route) => {
    remote.push(route.request().url());
    return route.abort();
  });
  const open = async () => {
    await page.goto("/qa/reading.html?shows&library");
    await page
      .getByRole("button", { name: "Import", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: /Immersion inbox/ }).click();
  };
  await open();
  const link = "https://example.test/video";
  const add = async () => {
    await page.getByLabel("Link or text").fill(link);
    await page.getByRole("button", { name: "Save in inbox" }).click();
    await expect(page.getByText("Pending (1)")).toBeVisible();
  };
  await add();
  await open();
  await add();
  await page.getByRole("button", { name: /^Link.txt/ }).click();
  await expect(page.getByText(link)).toBeVisible();
  await page.screenshot({ path: info.outputPath("inbox.png") });
  await page.getByRole("button", { name: "Keep in inbox" }).click();
  await page.getByRole("button", { name: "Remove Link.txt" }).click();
  await expect(page.getByText("Pending (0)")).toBeVisible();
  expect(remote).toEqual([]);
  await page.getByLabel("Link or text").fill("今日は晴れです。");
  await page.getByRole("button", { name: "Save in inbox" }).click();
  await page.getByRole("button", { name: /^Passage.txt/ }).click();
  await page.getByRole("button", { name: "Review import" }).click();
  await page.getByRole("button", { name: "Add to my library" }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toBeVisible();
  await open();
  await expect(page.getByText("Pending (0)")).toBeVisible();
});
