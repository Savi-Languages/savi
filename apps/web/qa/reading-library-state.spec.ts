import { expect, test } from "@playwright/test";

test("returning from a book keeps the current library search", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  const search = page.getByRole("textbox", { name: "Search reading library" });
  const filter = page
    .getByRole("group", { name: "Reading status" })
    .getByRole("button", { name: "Reading", exact: true });
  await search.fill("散歩");
  await filter.click();
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(search).toHaveValue("散歩");
  await expect(filter).toHaveAttribute("aria-pressed", "true");
});

test("empty filters explain where the books went", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await expect(
    page.getByRole("region", { name: "Continue reading" }),
  ).toBeVisible();
  for (const status of ["Finished", "Archived"]) {
    await page.getByRole("button", { name: status, exact: true }).click();
    await expect(
      page.getByRole("heading", {
        name: `No ${status.toLowerCase()} books`,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole("region", { name: "Continue reading" }),
    ).toHaveCount(0);
  }
});
