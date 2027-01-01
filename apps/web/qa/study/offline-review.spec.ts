import { expect, test } from "@playwright/test";

type Probe = Window & {
  offlineCards: { pending(): Promise<number[]>; drain(): Promise<unknown> };
};

test("A saved set opens after reload, grades offline and syncs once", async ({
  page,
}, info) => {
  test.setTimeout(120000);
  const external: string[] = [];
  const failures: string[] = [];
  page.on("pageerror", (error) => failures.push(error.message));
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    external.push(url.hostname);
    return route.abort();
  });
  // Local Vite still serves the code for a fresh document. Before any React
  // hook runs, the app sees offline status and its API transports reject.
  await page.addInitScript(() => {
    if (sessionStorage.getItem("qa.no-service"))
      Object.defineProperty(navigator, "onLine", {
        configurable: true,
        get: () => !sessionStorage.getItem("qa.no-service"),
      });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const pending = () =>
    page.evaluate(() => (window as Probe).offlineCards.pending());
  const drain = () =>
    page.evaluate(() => (window as Probe).offlineCards.drain());
  const saved = page.getByRole("region", { name: "Saved offline review" });
  const start = button("Start offline review");
  const summary = page.locator(".due-finish");
  const url =
    "/qa/?surface=menu&offlineCards&largeShelf&flashcardLibrary&singleCard";
  await page.goto(url);
  await button("Start review").click();
  await expect(page.getByText("Recording 1 example.")).toBeVisible();
  await button("Card display").click();
  await button("Save set for offline review").click();
  await expect(saved).toContainText("1 card saved");
  await button("Remove set").click();
  await button("Keep set").click();
  expect(await pending()).toEqual([]);
  await page.evaluate(() => sessionStorage.setItem("qa.no-service", "1"));
  const before = Date.now();
  await page.reload();
  await expect(start).toBeVisible();
  await expect(button("Start review")).toHaveCount(0);
  await page.context().setOffline(true);
  console.log("Offline set visible after reload (ms)", Date.now() - before);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    await start.focus();
    await expect(start).toBeFocused();
    await page.screenshot({
      path: info.outputPath("review-" + theme + ".png"),
    });
  }
  expect(
    await saved.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  await start.press("Enter");
  await expect(page.getByText("Recording 1 example.")).toHaveCount(0);
  await button("Show answer").click();
  await button("Card details").click();
  await expect(
    page.getByRole("dialog", { name: "Card details" }),
  ).toContainText("word");
  await button("Close Card details").click();
  await page.keyboard.press("3");
  await expect(summary).toContainText("1 word reviewed");
  await button("Undo last rating").click();
  expect(await pending()).toEqual([]);
  await page.keyboard.press("3");
  await summary.getByRole("button", { name: "Done" }).click();
  await expect.poll(pending).toEqual([3]);
  await expect(start).toHaveCount(0);
  await page.context().setOffline(false);
  await page.reload();
  await expect(page.getByText(/To prepare another set/)).toBeVisible();
  await expect(start).toHaveCount(0);
  expect(await pending()).toEqual([3]);
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.offline-requests")),
  ).toBeNull();
  await page.evaluate(() => {
    sessionStorage.removeItem("qa.no-service");
    window.dispatchEvent(new Event("online"));
  });
  await drain();
  await drain();
  expect(await pending()).toEqual([]);
  await expect(page.locator("body")).toHaveAttribute(
    "data-mixed-grades",
    "[3]",
  );
  expect(external).toEqual([]);
  expect(failures).toEqual([]);
});
