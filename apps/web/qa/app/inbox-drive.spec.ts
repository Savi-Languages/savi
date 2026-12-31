import { expect, test, type Page } from "@playwright/test";
import { sampleAudio } from "../sampleAudio";

function syntheticDrive() {
  let uploads = 0;
  let listings = 0;
  let downloads = 0;
  let started: Record<string, unknown>;
  let saved: Record<string, unknown> | undefined;
  let body: Buffer;
  async function open(page: Page) {
    await page.route("**/qa/inbox-drive/**", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (request.method() === "POST" && url.searchParams.has("uploadType")) {
        started = request.postDataJSON();
        return route.fulfill({
          status: 200,
          headers: { Location: "https://upload.test/inbox-put" },
        });
      }
      if (request.method() === "PUT" && url.pathname.endsWith("/inbox-put")) {
        uploads++;
        body = request.postDataBuffer()!;
        saved = { ...started, id: "file-one", size: body.length };
        return route.fulfill({ json: { id: "file-one", size: body.length } });
      }
      if (url.searchParams.get("alt") === "media") {
        downloads++;
        return route.fulfill({ body, contentType: "application/octet-stream" });
      }
      if (url.searchParams.get("q")?.includes("soakInbox")) {
        listings++;
        return route.fulfill({ json: { files: saved ? [saved] : [] } });
      }
      return route.abort();
    });
    await page.goto("/qa/reading.html?shows&library&inboxDrive");
    await page
      .getByRole("button", { name: "Import", exact: true })
      .first()
      .click();
    await page.getByRole("button", { name: /Immersion inbox/ }).click();
  }
  return {
    open,
    uploads: () => uploads,
    downloads: () => downloads,
    listings: () => listings,
    body: () => body.toString(),
  };
}

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function enable(page: Page) {
  await button(page, "Set up inbox sync").click();
  await expect(page.getByText(/Show inbox items from synthetic/)).toBeVisible();
  await button(page, "Enable inbox sync").click();
  await expect(button(page, "Refresh inbox")).toBeEnabled();
}

test("two inboxes transfer one approved item after reconnect", async ({
  page,
  browser,
}, info) => {
  const drive = syntheticDrive();
  const passage = "Synthetic only · 夕暮れ";
  const light = info.project.name === "small-phone";
  if (light) {
    await page.addInitScript(() =>
      localStorage.setItem("soak.appearance", "light"),
    );
    await page.emulateMedia({ reducedMotion: "reduce" });
  }
  await drive.open(page);
  if (light)
    await expect(page.locator("html")).toHaveAttribute("data-coast", "light");
  await page.getByLabel("Link or text").fill(passage);
  await button(page, "Save in inbox").click();
  await expect(page.getByText("Pending (1)")).toBeVisible();
  expect(drive.listings()).toBe(0);
  await enable(page);
  expect(drive.uploads()).toBe(0);
  await page.getByRole("button", { name: /^Passage.txt/ }).click();
  const captured = await page
    .locator(".coast-inbox time")
    .getAttribute("datetime");
  await expect(page.getByText(/Sync the entire original text/)).toBeVisible();
  expect(
    await page
      .locator(".coast-inbox")
      .evaluate(
        (inbox) =>
          inbox.scrollWidth <= inbox.clientWidth &&
          document.documentElement.scrollWidth <= window.innerWidth,
      ),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("sync-preview.png") });
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", {
      value: false,
      configurable: true,
    });
    window.dispatchEvent(new Event("offline"));
  });
  await button(page, "Upload when online").press("Enter");
  await expect(button(page, "Cancel upload")).toBeEnabled();
  expect(drive.uploads()).toBe(0);
  await button(page, "Cancel upload").click();
  await button(page, "Upload when online").click();
  await expect(button(page, "Cancel upload")).toBeEnabled();
  await page.evaluate(() => {
    Reflect.deleteProperty(navigator, "onLine");
    window.dispatchEvent(new Event("online"));
  });
  await expect(page.getByText(/Saved to Drive\./)).toBeVisible();
  expect(drive.uploads()).toBe(1);
  expect(drive.body()).toBe(passage);
  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const receiver = await context.newPage();
    await drive.open(receiver);
    await expect(receiver.getByText("Pending (0)")).toBeVisible();
    await enable(receiver);
    const entry = receiver.getByRole("button", { name: /Open from Drive/ });
    await expect(entry).toHaveCount(1);
    await button(receiver, "Refresh inbox").click();
    await expect(entry).toHaveCount(1);
    expect(drive.downloads()).toBe(0);
    await entry.click();
    await expect(receiver.getByText(passage)).toBeVisible();
    await expect(receiver.locator(".coast-inbox time")).toHaveAttribute(
      "datetime",
      captured!,
    );
    await button(receiver, "Keep in inbox").click();
    await expect(receiver.getByText("Pending (1)")).toBeVisible();
    await expect(entry).toHaveCount(0);
    expect(drive.downloads()).toBe(1);
    expect(drive.uploads()).toBe(1);
  } finally {
    await context.close();
  }
});

test("a received memo plays before the learner chooses transcription", async ({
  page,
  browser,
}) => {
  const drive = syntheticDrive();
  await drive.open(page);
  await page.getByLabel("Choose a file").setInputFiles({
    name: "Synthetic memo.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from(await sampleAudio(4).arrayBuffer()),
  });
  await expect(page.getByText("Pending (1)")).toBeVisible();
  await enable(page);
  await page.getByRole("button", { name: /^Synthetic memo/ }).click();
  await expect(page.getByText(/Sync the entire original audio/)).toBeVisible();
  expect(drive.uploads()).toBe(0);
  await button(page, "Upload this item").click();
  await expect(page.getByText(/Saved to Drive\./)).toBeVisible();

  const context = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const receiver = await context.newPage();
    await drive.open(receiver);
    await enable(receiver);
    await receiver.getByRole("button", { name: /Open from Drive/ }).click();
    const audio = receiver.locator(".coast-inbox audio");
    await expect(audio).toHaveJSProperty("paused", true);
    await button(receiver, "Play preview").click();
    await expect(audio).toHaveJSProperty("duration", 4);
    await expect
      .poll(() => audio.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeGreaterThan(0);
    await button(receiver, "Stop preview").click();
    await expect(audio).toHaveJSProperty("paused", true);
    await button(receiver, "Review import").click();
    await expect(button(receiver, "Transcribe and preview")).toBeEnabled();
    expect(drive.uploads()).toBe(1);
    expect(drive.downloads()).toBe(1);
  } finally {
    await context.close();
  }
});
