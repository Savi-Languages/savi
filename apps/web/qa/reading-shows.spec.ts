import { test, expect } from "@playwright/test";
const heading = /S01E01/;
async function openFirst(page: import("@playwright/test").Page, query = "") {
  await page.goto("/qa/reading.html?shows" + query);
  await page.getByRole("button", { name: /Read from your shows/ }).click();
  await page.getByRole("button", { name: /QA Show/ }).click();
  const rows = page.locator(".reading-episode-row");
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText("S01E01");
  await expect(rows.nth(1)).toContainText("S01E02");
  await rows.first().click();
  await expect(page.getByRole("heading", { name: heading })).toBeVisible();
}
test("show → episode → resume preview → next episode", async ({ page }) => {
  await openFirst(page);
  const source = page.getByText(/Original subtitle transcript/);
  await expect(source).toBeHidden();
  await page.getByRole("button", { name: "Reader settings" }).click();
  await page.getByText("Audiobook", { exact: true }).click();
  await expect(source).toContainText("Audio for some passages");
  await page.getByRole("button", { name: "Close Reader settings" }).click();
  await expect(
    page.getByRole("button", { name: "Read", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Open passage 25", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  // Back returns to the episode list when opened through a show.
  await page.getByRole("button", { name: "← Your shows", exact: true }).click();
  await page.getByRole("button", { name: "← Reading", exact: true }).click();
  const resume = page.getByRole("region", { name: "Continue reading" });
  await expect(resume).toContainText("第25節");
  await page.goto("/qa/reading.html?shows");
  await resume.getByRole("button", { name: /S01E01/ }).click();
  await expect(
    page.getByRole("button", { name: "Open passage 25", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("60");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await page
    .getByRole("button", { name: "Finish episode", exact: true })
    .click();
  await page.getByRole("button", { name: /Next episode:.*S01E02/ }).click();
  await expect(page.getByRole("heading", { name: /S01E02/ })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test(
  "old server retains source and " + "progress locally without lossy upload",
  async ({ page }) => {
    await openFirst(page, "&oldReadingServer");
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await page
      .getByRole("button", { name: "← Your shows", exact: true })
      .click();
    await page.getByRole("button", { name: "← Reading", exact: true }).click();
    await expect(
      page.getByText(/cloud sync needs a server update/),
    ).toHaveCount(0);
    expect(
      await page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem("savi.qa.reading.remote") ?? "[]",
          ).filter((r: any) => r.document.source).length,
      ),
    ).toBe(0);
    await page.goto("/qa/reading.html?shows&oldReadingServer");
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  },
);

test(
  "explicit audio download plays after the show library becomes " +
    "unavailable",
  async ({ page }) => {
    await openFirst(page);
    await page
      .getByRole("button", { name: "Reader settings", exact: true })
      .click();
    await page.getByText("Audiobook", { exact: true }).click();
    await page
      .getByRole("button", { name: "Save episode audio offline", exact: true })
      .click();
    await expect(
      page.getByText("Episode audio saved for offline listening.", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Close Reader settings", exact: true })
      .click();
    await page.goto("/qa/reading.html?shows&libraryOffline");
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.currentTime),
      )
      .toBeGreaterThan(0);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
  },
);

test("resume previews include a show opened in another language", async ({
  page,
}) => {
  await openFirst(page, "&showLanguage=en");
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await page.getByRole("button", { name: "← Your shows", exact: true }).click();
  await page.getByRole("button", { name: "← Reading", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Continue reading" }),
  ).toContainText("S01E01");
});

test(
  "a slow audio load preserves the " + "saved playback position on resume",
  async ({ page }) => {
    await page.addInitScript(() => {
      const original = URL.createObjectURL.bind(URL);
      URL.createObjectURL = (blob) => {
        if (blob instanceof Blob && blob.type.startsWith("audio/")) {
          void blob.arrayBuffer().then((bytes) => {
            (window as any).__qaAudioBytes = Array.from(new Uint8Array(bytes));
          });
          return location.origin + "/qa/slow-reader.wav";
        }
        return original(blob);
      };
    });
    await page.route("**/qa/slow-reader.wav", async (route) => {
      await page.waitForFunction(() => !!(window as any).__qaAudioBytes);
      const bytes = await page.evaluate(() => (window as any).__qaAudioBytes);
      await new Promise((resolve) => setTimeout(resolve, 1100));
      const range = /bytes=(\d+)-(\d*)/.exec(
        route.request().headers()["range"] ?? "",
      );
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2]
        ? Math.min(Number(range[2]), bytes.length - 1)
        : bytes.length - 1;
      await route.fulfill({
        status: range ? 206 : 200,
        contentType: "audio/wav",
        headers: {
          "Accept-Ranges": "bytes",
          ...(range
            ? { "Content-Range": `bytes ${start}-${end}/${bytes.length}` }
            : {}),
        },
        body: Buffer.from(bytes.slice(start, end + 1)),
      });
    });
    await openFirst(page);
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.readyState),
      )
      .toBeGreaterThanOrEqual(4);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await page.locator("audio").evaluate((a: HTMLAudioElement) => {
      a.currentTime = 5;
      a.dispatchEvent(new Event("timeupdate"));
    });
    await expect(
      page.getByLabel("Audio position", { exact: true }),
    ).toHaveValue("5000");
    await page.getByRole("button", { name: "Back to reading library" }).click();
    await page
      .getByRole("button", { name: "← Your shows", exact: true })
      .click();
    await page.getByRole("button", { name: "← Reading", exact: true }).click();
    await page.goto("/qa/reading.html?shows");
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await page.getByRole("button", { name: "Play", exact: true }).click();
    await expect
      .poll(() =>
        page.locator("audio").evaluate((a: HTMLAudioElement) => a.readyState),
      )
      .toBeGreaterThanOrEqual(4);
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    const resumed = Number(
      await page.getByLabel("Audio position", { exact: true }).inputValue(),
    );
    expect(resumed).toBeGreaterThanOrEqual(4900);
    expect(resumed).toBeLessThan(6500);
  },
);
