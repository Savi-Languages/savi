import { test, expect } from "@playwright/test";

test("the sample plays locally and sign-in gates saving", async ({ page }) => {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (["fetch", "xhr"].includes(request.resourceType()))
      requests.push(request.url());
  });
  await page.goto("/qa/coast-entry.html");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Try a Japanese story");
  await click("Play");
  const player = page.locator("audio");
  await expect
    .poll(() => player.evaluate((el) => (el as HTMLAudioElement).currentTime))
    .toBeGreaterThan(0);
  await click("Pause");
  await click("Next line");
  await expect(page.getByText("LINE 2 OF 12")).toBeVisible();
  await click("Previous line");
  await page.locator(".sample-sentence button").first().click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toContainText("ゆうぐれ");
  await expect(sheet).toContainText("dusk");
  await expect(sheet).toContainText("nightfall");
  await click("Play sentence");
  await expect(sheet.getByLabel("Pause sentence")).toBeVisible();
  await player.evaluate((el) => {
    const audio = el as HTMLAudioElement;
    audio.currentTime = audio.duration - 0.15;
  });
  await expect(sheet.getByLabel("Play sentence")).toBeVisible();
  await click("Close word study");
  await expect(page.getByText("LINE 1 OF 12")).toBeVisible();
  await click("Next line");
  await page
    .locator(".sample-sentence button")
    .filter({
      hasText: "銀色",
    })
    .click();
  await expect(sheet).toContainText("silver");
  await expect(sheet).toContainText("color");
  await click("Sign in to save words");
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await click("Back");
  await click("Create an account");
  await expect(
    page.getByRole("heading", { name: "Create account" }),
  ).toBeVisible();
  expect(
    requests.filter((url) => url.includes("/v2/") || url.includes("/auth/v1/")),
  ).toEqual([]);
});

test("Coast welcome artwork and the complete offline story", async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 840 });
  await page.addInitScript(() =>
    localStorage.setItem("soak.appearance", "light"),
  );
  await page.goto("/qa/coast-entry.html");
  await page.evaluate(() => document.fonts.ready);
  // Studio reserves 52px of the 892px screen for Android system bars.
  const cover = page.locator(".welcome-cover");
  await expect(cover).toHaveCSS("border-radius", "22px");
  const rect = await cover.boundingBox();
  expect(rect?.x).toBeCloseTo(24.3, 1);
  expect(rect?.width).toBeCloseTo(363.4, 1);
  expect(rect?.height).toBeCloseTo(430.2, 1);
  expect(rect?.y).toBe(15);
  await expect(cover.locator("path").first()).toHaveCSS(
    "fill",
    "rgb(194, 228, 255)",
  );
  await expect(page.getByRole("heading")).toHaveCSS("font-size", "37px");
  const start = page.getByRole("button", { name: "Try a Japanese story" });
  await expect(start).toHaveCSS("height", "55px");
  expect((await start.boundingBox())?.y).toBe(647);
  await start.click();
  for (let index = 0; index < 12; index++) {
    await expect(
      page.getByText("LINE " + (index + 1) + " OF 12", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    const audio = page.locator("audio");
    await expect
      .poll(() => audio.evaluate((a) => (a as HTMLAudioElement).currentTime))
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    const next = page.getByRole("button", { name: "Next line" });
    if (index < 11) await next.click();
    else await expect(next).toBeDisabled();
  }
});

test("confirmation clears the password and allows another email", async ({
  page,
}) => {
  await page.goto("/qa/coast-entry.html?mode=verify");
  const click = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await click("Create an account");
  const email = page.getByLabel("Email", { exact: true });
  const password = page.getByLabel("Password", { exact: true });
  await email.fill("alex@example.test");
  await password.fill("example-only");
  await click("Create account");
  await expect(page.getByRole("status")).toContainText("alex@example.test");
  await click("Use another email");
  await expect(email).toHaveValue("");
  await expect(password).toHaveValue("");
  await email.fill("test@example.test");
  await password.fill("example-only");
  await click("Create account");
  await click("Return to sign in");
  await expect(password).toHaveValue("");
  await expect(email).toHaveValue("test@example.test");
  await expect(page.getByRole("navigation")).toHaveCount(0);
});

for (const mode of ["startup", "reconnect"]) {
  test(
    mode + " keeps the story separate from the account",
    async ({ page }) => {
      await page.goto("/qa/coast-entry.html?mode=" + mode);
      await page.getByRole("button", { name: "Try the free story" }).click();
      await expect(page.locator(".sample-sentence").first()).toBeVisible();
      await expect(page.getByRole("navigation")).toHaveCount(0);
      await page.locator(".free-story header button").first().click();
      await page.getByRole("button", { name: /Retry/ }).click();
      await expect(page.getByRole("button", { name: "Sign in" })).toBeVisible();
    },
  );
}
