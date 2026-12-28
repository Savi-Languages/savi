import { expect, test } from "@playwright/test";

test("recall hides the cue until listening and resumes a skipped stage", async ({
  page,
}, info) => {
  await page.goto("/qa/reading.html?wordDialog=episode&ankiFilePreview");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Listen").click();
  const open = async () => {
    await btn("Player settings").click();
    await btn("Episode recall").click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "Episode recall" });
  await dialog.getByText("Start recall check").click();
  await expect(dialog.getByText("Yes")).toBeDisabled();
  await expect(dialog.locator("[lang]")).toHaveCount(0);
  await dialog.getByText("Skip", { exact: true }).click();
  await expect(dialog.getByText("Line 1 · reading")).toBeVisible();
  await expect(dialog.locator("[lang]")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await open();
  await expect(dialog.getByText("Line 1 · reading")).toBeVisible();
  await expect(dialog.getByText("Yes")).toBeEnabled();
  await page.screenshot({ path: info.outputPath("recall.png") });
  await dialog.getByText("Not yet", { exact: true }).click();
  await expect(dialog.getByText("Line 1 · reading")).toHaveCount(0);
});
