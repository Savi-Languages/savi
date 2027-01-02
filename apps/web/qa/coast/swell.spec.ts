import { test, expect } from "@playwright/test";

for (const mode of ["light", "dark", "system"]) {
  test("Swell uses " + mode + " before React starts", async ({ page }) => {
    await page.emulateMedia({
      colorScheme: mode === "light" ? "dark" : "light",
      reducedMotion: "no-preference",
    });
    await page.addInitScript((value: string) => {
      localStorage.setItem("soak.appearance", value);
      localStorage.setItem("soak.reduceMotion", "true");
    }, mode);
    // Hold the actual web entry at first paint. No fake auth or timer.
    await page.route("**/src/main.tsx*", (route) => route.abort());
    await page.goto("/");
    const root = page.locator("html");
    await expect(root).toHaveAttribute(
      "data-coast",
      mode === "system" ? "light" : mode,
    );
    await expect(root).toHaveAttribute("data-reduce-motion", "");
    const launch = page.getByRole("status", { name: "Opening Soak" });
    const wave = launch.locator(".coast-wave");
    await expect(wave).toBeVisible();
    // Vite may inline the static mark. The animated loop stays external.
    const image = await wave.evaluate(
      (el) => getComputedStyle(el).backgroundImage,
    );
    expect(image).toMatch(/mark\.svg|data:image\/svg\+xml/);
    expect(decodeURIComponent(image)).not.toMatch(/<animate|\/loop[.-]/);
    expect(
      (await page.requests()).some((r) => r.url().includes("/loop.svg")),
    ).toBe(false);
    const signature = await launch.evaluate(
      (el) => getComputedStyle(el, "::before").backgroundImage,
    );
    expect(signature).not.toBe("none");
  });
}
