import { expect, type Page } from "@playwright/test";

export async function openReadingImport(page: Page) {
  await page
    .getByRole("button", { name: "＋ Add a book", exact: true })
    .click();
  // setInputFiles can populate a disabled control while draft recovery
  // is pending. Wait until the dialog can accept a real user selection.
  await expect(
    page.getByLabel("Text or aligned transcript", { exact: true }),
  ).toBeEnabled();
}
