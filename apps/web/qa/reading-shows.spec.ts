import { wav } from "./reading-wav";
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
  await expect(
    page.getByText("Original subtitle transcript", { exact: false }),
  ).toBeVisible();
  await expect(page.locator(".reading-source-note")).toContainText(
    "some passages",
  );
  await expect(
    page.getByRole("button", { name: "Read", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Book contents" }).click();
  await page.getByLabel("Go to passage", { exact: true }).fill("25");
  await page.getByRole("button", { name: "Go", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Play passage 25", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to reading library" }).click();
  // Back returns to the episode list when opened through a show.
  await page.getByRole("button", { name: "← Your shows", exact: true }).click();
  await page.getByRole("button", { name: "← Reading", exact: true }).click();
  const resume = page.getByRole("region", { name: "Continue reading" });
  await expect(resume).toContainText("第25節");
  await page.reload();
  await resume.getByRole("button", { name: /S01E01/ }).click();
  await expect(
    page.getByRole("button", { name: "Play passage 25", exact: true }),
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
test("old server retains source and progress locally without lossy upload", async ({
  page,
}) => {
  await openFirst(page, "&oldReadingServer");
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await page.getByRole("button", { name: "← Your shows", exact: true }).click();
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
  await page.reload();
  await page
    .getByRole("region", { name: "Continue reading" })
    .getByRole("button", { name: /S01E01/ })
    .click();
  await expect(page.getByRole("heading", { name: heading })).toBeVisible();
});

test("explicit audio download plays after the show library becomes unavailable", async ({
  page,
}) => {
  await openFirst(page);
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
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
});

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

test("a slow audio load preserves the saved playback position on resume", async ({ page }) => {
  test.setTimeout(60_000);
  // Generate the same synthetic audio in the runner. Sending 384,044 numbers
  // across the browser boundary per range request masked the resume behavior.
  const bytes = Buffer.from(await wav().arrayBuffer());
  await page.addInitScript(() => {
    // WebKit can move from HAVE_ENOUGH_DATA back to HAVE_CURRENT_DATA
    // between Playwright polls. Capture readiness on this audio element.
    const observe = (event: Event) => {
      const audio = event.target;
      if (audio instanceof HTMLAudioElement &&
          audio.readyState === audio.HAVE_ENOUGH_DATA) {
        audio.dataset.qaCanPlayThrough = "true";
      }
    };
    for (const name of ["canplaythrough", "playing", "progress", "timeupdate"]) {
      document.addEventListener(name, observe, true);
    }
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) =>
      blob instanceof Blob && blob.type.startsWith("audio/")
        ? location.origin + "/qa/slow-reader.wav"
        : original(blob);
  });
  await page.route("**/qa/slow-reader.wav", async route => {
    await new Promise(resolve => setTimeout(resolve, 1100));
    const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers()["range"] ?? "");
    const start = range ? Number(range[1]) : 0;
    const end = range?.[2] ? Math.min(Number(range[2]), bytes.length - 1) : bytes.length - 1;
    await route.fulfill({status:range ? 206 : 200,contentType:"audio/wav",
      headers:{"Accept-Ranges":"bytes",...(range ? {"Content-Range":`bytes ${start}-${end}/${bytes.length}`} : {})},
      body:bytes.subarray(start,end+1)});
  });
  const playUntilReady = async (fromSeconds: number) => {
    await page.getByRole("button", { name: "Play", exact: true }).click();
    // Allow time to decode and seek, then check the position immediately.
    // Some engines play fully buffered WAVs at HAVE_CURRENT_DATA.
    await page.waitForFunction((from) => {
      const a = document.querySelector("audio");
      if (!a || a.paused || a.seeking || a.currentTime === 0 ||
          a.currentTime === from) return false;
      const buffered = a.buffered;
      const allRemainingBuffered = Array.from({ length: buffered.length }, (_, i) =>
        buffered.start(i) <= a.currentTime && buffered.end(i) >= a.duration,
      ).some(Boolean);
      return a.readyState === a.HAVE_ENOUGH_DATA ||
        a.dataset.qaCanPlayThrough === "true" || allRemainingBuffered;
    }, fromSeconds, { timeout: 15_000, polling: 30 });
    await page.getByRole("button", { name: "Pause", exact: true }).click();
  };
  await openFirst(page);
  await playUntilReady(0);
  await page.locator("audio").evaluate((a:HTMLAudioElement) => { a.currentTime = 5; a.dispatchEvent(new Event("timeupdate")); });
  await expect(page.getByLabel("Audio position", {exact:true})).toHaveValue("5000");
  await page.getByRole("button",{name:"Back to reading library"}).click();
  await page.getByRole("button", {name:"← Your shows",exact:true}).click();
  await page.getByRole("button", {name:"← Reading",exact:true}).click();
  await page.reload();
  await page.getByRole("region",{name:"Continue reading"}).getByRole("button",{name:/S01E01/}).click();
  await playUntilReady(5);
  const resumed = Number(await page.getByLabel("Audio position",{exact:true}).inputValue());
  expect(resumed).toBeGreaterThanOrEqual(4900);
  expect(resumed).toBeLessThan(6500);
});
