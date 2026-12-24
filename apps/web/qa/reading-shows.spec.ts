import { once } from "node:events";
import { createServer } from "node:http";
import { test, expect, type Page } from "@playwright/test";
import { wavResponse } from "./playerAudio";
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
    page.getByRole("button", { name: "Study passage 25", exact: true }),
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
    page.getByRole("button", { name: "Study passage 25", exact: true }),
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
    await page.reload();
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
    await page
      .getByRole("button", { name: "Save episode audio offline", exact: true })
      .click();
    const receipt = page
      .getByRole("dialog")
      .getByText("Episode audio saved for offline listening.", { exact: true });
    await expect(receipt).toBeVisible();
    await expect(receipt).toBeInViewport({ ratio: 0.95 });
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

type AudioWindow = Window & { qaAudio?: Promise<string> };

// Use a real HTTP response for byte-range seeks. WebKit can stall after
// receiving a complete 206 via route.fulfill during a slow resume.
async function serveSlowAudio(page: Page) {
  const server = createServer(async (req, res) => {
    if (req.url !== "/slow-reader.wav") return res.writeHead(404).end();
    try {
      const data = await page.evaluate(() => (window as AudioWindow).qaAudio);
      if (res.destroyed) return;
      if (!data) throw new Error("Missing slow-reader audio");
      const wav = wavResponse(req.headers.range, Buffer.from(data, "base64"));
      res.writeHead(wav.status, {
        ...wav.headers,
        "Content-Length": wav.body.length,
        "Cache-Control": "no-store",
      });
      res.end(wav.body);
    } catch (error) {
      if (!res.destroyed) res.destroy(error as Error);
    }
  });
  page.once("close", () => {
    server.close();
    server.closeAllConnections();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No port");
  const url = `http://127.0.0.1:${address.port}/slow-reader.wav`;
  await page.addInitScript((url) => {
    const original = URL.createObjectURL.bind(URL);
    URL.createObjectURL = (blob) => {
      if (!(blob instanceof Blob && blob.type.startsWith("audio/"))) {
        return original(blob);
      }
      // Delay this media load once. WebKit requests several byte ranges
      // for one file, and every range must see the same original bytes.
      (window as AudioWindow).qaAudio = new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(reader.error);
        reader.onload = () => {
          const data = String(reader.result).split(",")[1];
          setTimeout(() => resolve(data), 1100);
        };
        reader.readAsDataURL(blob);
      });
      return url;
    };
  }, url);
}

test(
  "a slow audio load preserves the " + "saved playback position on resume",
  async ({ page }) => {
    await serveSlowAudio(page);
    // WebKit can keep playing at HAVE_CURRENT_DATA. Verify the decoded
    // duration and an advancing clock, including where playback started.
    // Waiting only for position 5 would also pass after playing from zero.
    const playAndPause = async (start: number) => {
      const audio = page.locator("audio");
      // Sample the first frame and press the real Pause control in the
      // browser. A trace round trip can outlast the entire resume window.
      const sample = await audio.evaluateHandle((a: HTMLAudioElement) => {
        const result = { first: -1, elapsed: 0 };
        const observe = () => {
          if (!a.isConnected || a.error || a.ended) return;
          if (!a.paused && !a.seeking && a.readyState >= a.HAVE_CURRENT_DATA) {
            if (result.first < 0) result.first = a.currentTime;
            const elapsed = a.currentTime - result.first;
            const pause = document.querySelector<HTMLButtonElement>(
              '.reading-controls button[aria-label="Pause"]',
            );
            if (elapsed > 0.1 && pause?.checkVisibility() && !pause.disabled) {
              pause.click();
              result.elapsed = elapsed;
              return;
            }
          }
          requestAnimationFrame(observe);
        };
        requestAnimationFrame(observe);
        return result;
      });
      await page.getByRole("button", { name: "Play", exact: true }).click();
      await expect
        .poll(() => sample.evaluate((r) => r.elapsed), { timeout: 8000 })
        .toBeGreaterThan(0.1);
      await expect(
        page.getByRole("button", { name: "Play", exact: true }),
      ).toBeVisible();
      const first = await sample.evaluate((r) => r.first);
      await sample.dispose();
      expect(first).toBeGreaterThanOrEqual(start - 0.1);
      expect(first).toBeLessThan(start + 1.5);
      const state = await audio.evaluate((a: HTMLAudioElement) => ({
        time: a.currentTime,
        paused: a.paused,
        error: a.error?.code ?? null,
        duration: a.duration,
      }));
      expect(state).toMatchObject({ paused: true, error: null });
      expect(state.time - first).toBeGreaterThan(0.1);
      expect(state.duration).toBeCloseTo(12, 1);
    };
    await openFirst(page);
    await playAndPause(0);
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
    await page.reload();
    await page
      .getByRole("region", { name: "Continue reading" })
      .getByRole("button", { name: /S01E01/ })
      .click();
    await playAndPause(5);
    const resumed = Number(
      await page.getByLabel("Audio position", { exact: true }).inputValue(),
    );
    expect(resumed).toBeGreaterThanOrEqual(4900);
    expect(resumed).toBeLessThan(6500);
  },
);
