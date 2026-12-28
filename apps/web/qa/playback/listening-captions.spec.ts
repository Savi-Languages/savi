import { expect, test } from "@playwright/test";
test("listening captions use an explicit mode and a keyboard reveal", async ({
  page,
}, info) => {
  await page.goto("/qa/reading.html?wordDialog=episode&ankiFilePreview");
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  await btn("Listen").click();
  await btn("Player settings").click();
  await page
    .locator("summary")
    .filter({ hasText: "Transcript display" })
    .click();
  const group = page.getByRole("group", { name: "Listening captions" });
  await expect(group.getByRole("button", { name: "Full" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await group.getByRole("button", { name: "Delayed" }).click();
  await page.keyboard.press("Escape");
  await btn("Reveal line").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".book-listen [lang]")).toBeVisible();
  await page.screenshot({
    path: info.outputPath("hint.png"),
    animations: "disabled",
  });
  await btn("Open transcript").click();
  await expect(btn("Read")).toHaveAttribute("aria-pressed", "true");
  await btn("Player settings").click();
  await page
    .locator("summary")
    .filter({ hasText: "Transcript display" })
    .click();
  await expect(group.getByRole("button", { name: "Delayed" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});
