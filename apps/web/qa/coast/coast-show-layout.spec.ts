import { expect, test } from "@playwright/test";

for (const theme of ["light", "dark"]) {
  test("episode artwork and navigation in " + theme, async ({ page }) => {
    await page.addInitScript(
      (value) => localStorage.setItem("soak.appearance", value),
      theme,
    );
    await page.goto(
      "/qa/reading.html?shows&library&coastShelf&" +
        "coastReader&coastListen&coastAccount&vocabulary",
    );
    await page.getByText("海辺の手紙", { exact: true }).first().click();
    const heading = page.locator(".coast-series");
    const list = page.getByRole("region", { name: "Episodes", exact: true });
    await expect(list).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-coast", theme);
    await expect(
      page
        .getByRole("navigation", { name: "Main" })
        .getByRole("button", { name: "Library", exact: true }),
    ).toBeVisible();
    const cover = heading.locator(".show-art");
    const art = cover.locator("svg");
    await expect(art).toBeVisible();
    const frame = (await cover.boundingBox())!;
    const picture = (await art.boundingBox())!;
    expect(Math.abs(picture.width - frame.width)).toBeLessThan(1);
    expect(Math.abs(picture.height - frame.height)).toBeLessThan(1);
    const rows = (await list.boundingBox())!;
    if (await page.evaluate(() => matchMedia("(min-width: 60rem)").matches)) {
      expect(rows.x).toBeGreaterThan(frame.x + frame.width);
      expect(Math.abs(rows.y - frame.y)).toBeLessThan(1);
    } else {
      expect(rows.y).toBeGreaterThan(frame.y + frame.height);
    }
    await heading.getByRole("button", { name: "Back to shows" }).click();
    await expect(page.locator(".showCard").first()).toBeVisible();
  });
}
