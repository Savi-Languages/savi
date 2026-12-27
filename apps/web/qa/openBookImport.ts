import type { Page } from "@playwright/test";
export async function openBookImport(page: Page) {
  const add = page.getByRole("dialog", { name: "Add to Soak" });
  if (!(await add.isVisible())) {
    await page
      .getByRole("button", { name: "Import", exact: true })
      .first()
      .click();
  }
  await add.getByRole("button", { name: /Add a book/ }).click();
}
