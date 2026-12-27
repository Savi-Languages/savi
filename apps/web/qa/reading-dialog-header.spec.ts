import { test, expect } from "@playwright/test";
test("long reader settings keep their close action in view", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Reader settings",
    exact: true,
  });
  await dialog.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(
    page.getByRole("button", { name: "Close Reader settings", exact: true }),
  ).toBeInViewport({ ratio: 1 });
  await page
    .getByRole("button", { name: "Close Reader settings", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
});
