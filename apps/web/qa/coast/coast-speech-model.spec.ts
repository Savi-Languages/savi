import { expect, test } from "@playwright/test";

test("Local speech installation needs a separate listening choice", async ({
  page,
}, info) => {
  const external: string[] = [];
  await page.route(/^https?:/, (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1") return route.continue();
    external.push(url.hostname);
    return route.abort();
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/qa/reading.html?shows&library&coastAccount&coastDesktop&speechModel",
  );
  await page.locator(".showCard").first().waitFor();
  await page.evaluate(() => {
    history.pushState(null, "", "/settings");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await page
    .getByRole("button", { name: "Background listening", exact: true })
    .first()
    .click();
  const region = page.getByRole("region", { name: "Background speech model" });
  const toggle = page.getByRole("switch", { name: "Listen on this computer" });
  const button = (name: string) => region.getByRole("button", { name });
  const download = button("Download Whisper Small");
  const actions = () =>
    page.evaluate(() => sessionStorage.getItem("qa.speechActions")?.trim());
  await expect(region).toContainText("466 MiB · 1,200 MiB free");
  await expect(region).toContainText("MIT license");
  await expect(toggle).toBeDisabled();
  await expect(download).toBeEnabled();
  expect(await actions()).toMatch(/^status( status)*$/);

  for (const theme of ["light", "dark"]) {
    await page.evaluate((value) => {
      document.documentElement.dataset.coast = value;
    }, theme);
    await download.scrollIntoViewIfNeeded();
    await download.focus();
    await expect(download).toBeFocused();
    await page.screenshot({ path: info.outputPath("model-" + theme + ".png") });
  }
  const overflow = await download.evaluate((el) => {
    const label = el.textContent;
    try {
      el.textContent = "Download the local speech model for this computer";
      return el.scrollWidth - el.clientWidth;
    } finally {
      el.textContent = label;
    }
  });
  expect(overflow).toBeLessThanOrEqual(1);
  await download.press("Enter");
  await expect(toggle).toBeDisabled();
  await button("Cancel download").press("Enter");
  await expect(download).toBeEnabled();
  await download.click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await button("Remove model").click();
  await button("Keep model").click();
  await expect(toggle).toBeEnabled();
  await button("Remove model").click();
  await button("Confirm removal").click();
  await expect(region).toContainText("Restart Soak");
  await expect(toggle).toBeDisabled();
  expect(await actions()).toMatch(/^(status )+install cancel install remove$/);
  expect(
    await page.evaluate(() => sessionStorage.getItem("qa.listen")),
  ).toBeNull();
  expect(external).toEqual([]);
});
