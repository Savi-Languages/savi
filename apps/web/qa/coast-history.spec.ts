import { expect, test } from "@playwright/test";

test("Netflix history imports selected time only once", async ({ page }) => {
  await page.route(/^https?:/, (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1"
      ? route.continue()
      : route.abort(),
  );
  await page.goto(
    "/qa/reading.html?shows&library&coastAccount&coastHistory&vocabulary",
  );
  await page
    .getByRole("button", { name: "Import", exact: true })
    .first()
    .click();
  await page.getByRole("button", { name: /Import viewing history/ }).click();
  await page.getByLabel("Netflix profile").fill("Test");
  await page.getByLabel("Viewing activity CSV").setInputFiles({
    name: "test.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Title,Date\n海辺の手紙 S01E01,9/1/2024\n海辺の手紙 S01E02,9/2/2024",
    ),
  });
  await page.getByRole("button", { name: "Preview import" }).click();
  const check = page.getByRole("dialog", { name: "Check viewing history" });
  const submit = check.getByRole("button", { name: /Import 2 viewing/ });
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(check.getByText(/2 viewing records imported/)).toBeVisible();
  await expect(
    check.getByRole("button", { name: /Import 0 viewing/ }),
  ).toBeDisabled();
  const ms = await page.evaluate(() => {
    type Batch = { sessions?: { engagedMs: number }[] };
    const events: Batch[] = JSON.parse(sessionStorage["qa.events"] ?? "[]");
    return events
      .flatMap((batch) => batch.sessions ?? [])
      .reduce((total, session) => total + session.engagedMs, 0);
  });
  expect(ms).toBe(48 * 60_000);
});
