import { test, expect } from "@playwright/test";

test("Back dismisses the word, then the story, in that order", async ({
  page,
}) => {
  await page.goto("/qa/coast-entry.html");
  const back = () =>
    page.evaluate(() =>
      document.dispatchEvent(
        new Event("savi:native-back", { bubbles: true, cancelable: true }),
      ),
    );
  const start = page.getByRole("button", { name: "Try a Japanese story" });
  await start.click();
  await page.getByRole("button", { name: "Next line" }).click();
  const word = page.locator(".sample-sentence button").first();
  await word.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  expect(await back()).toBe(false);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByText("LINE 2 OF 12")).toBeVisible();
  expect(await back()).toBe(false);
  await expect(start).toBeVisible();
  expect(await back()).toBe(true);
});

test("sign-in failure and mode changes keep passwords private", async ({
  page,
}) => {
  await page.goto("/qa/coast-entry.html");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Sign in").click();
  const email = page.getByLabel("Email", { exact: true });
  const pass = page.getByLabel("Password", { exact: true });
  await expect(pass).toHaveAttribute("autocomplete", "current-password");
  await email.fill("alex@example.test");
  await pass.fill("example-only");
  await button("Show password").click();
  await expect(pass).toHaveAttribute("type", "text");
  await expect(button("Hide password")).toHaveAttribute("aria-pressed", "true");
  await button("Hide password").click();
  await button("Sign in").click();
  await expect(page.getByRole("alert")).toContainText("connection");
  await button("Create an account").click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(email).toHaveValue("alex@example.test");
  await expect(pass).toHaveValue("");
  await expect(pass).toHaveAttribute("type", "password");
  await expect(pass).toHaveAttribute("autocomplete", "new-password");
  await pass.fill("example-only");
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("heading", { name: "Create account" }),
  ).toHaveCount(0);
  await button("Sign in").click();
  await expect(pass).toHaveValue("");
});

test("verification fits narrow screens with a long address", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await page.goto("/qa/coast-entry.html?mode=verify");
  await page.getByRole("button", { name: "Create an account" }).click();
  const address = "a".repeat(62) + "@example.test";
  await page.getByLabel("Email", { exact: true }).fill(address);
  await page.getByLabel("Password", { exact: true }).fill("example-only");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("status")).toContainText(address);
  const main = page.getByRole("main");
  expect(await main.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.getByRole("button", { name: "Use another email" }).click();
  await expect(page.getByLabel("Email", { exact: true })).toHaveValue("");
});

test("wide welcome copy and word study stay aligned", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await page.goto("/qa/coast-entry.html");
  const start = page.getByRole("button", { name: "Try a Japanese story" });
  await expect(start).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const title = await page.getByRole("heading").boundingBox();
  const intro = await page.locator(".welcome p").boundingBox();
  const cta = await start.boundingBox();
  expect(intro!.y).toBeGreaterThan(title!.y + title!.height);
  expect(cta!.y).toBeGreaterThan(intro!.y + intro!.height);
  await start.click();
  await page.locator(".sample-sentence button").first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box!.x + box!.width / 2).toBeCloseTo(640, 0);
  expect(box!.y).toBeGreaterThan(0);
  await page
    .getByRole("button", { name: "Close word study", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
});
