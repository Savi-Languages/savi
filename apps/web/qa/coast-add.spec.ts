import { expect, test } from "@playwright/test";

test("Add opens device controls directly and keeps the selected model", async ({
  page,
}) => {
  await page.goto(
    "/qa/reading.html?coastDevice&library&shows&coastHome&coastAccount",
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true }).first();
  await button("Import").click();
  const add = page.getByRole("dialog", { name: "Add to Soak" });
  const openModels = () => button("On-device speech models").click();
  await openModels();
  const model = page.getByRole("radio", { name: /Tiny · Q5/ });
  await model.check();
  await button("Save default").click();
  await openModels();
  await expect(model).toBeChecked();
  await page.keyboard.press("Escape");
  await add.getByRole("button", { name: /Record device audio/ }).click();
  await expect(
    page.getByRole("dialog", { name: "Device audio", exact: true }),
  ).toBeVisible();
  await expect(add).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(add).toBeVisible();
  await add.getByRole("button", { name: /Add a book/ }).click();
  await page
    .locator('input[type="file"]')
    .nth(1)
    .setInputFiles({
      name: "Transcript.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from("fixture"),
    });
  await expect(
    page.getByRole("button", { name: /Speech models.*Tiny · Q5/ }),
  ).toBeVisible();
});
