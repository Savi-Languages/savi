import { createServer } from "node:http";
import { test as base, expect } from "@playwright/test";
import { wavResponse } from "../playerAudio";
import { probeReadingWav } from "../readingWav";
import { sampleAudio } from "../sampleAudio";

// Windows WebKit can delegate WAV playback to a native decoder that
// cannot open blob URLs. Probe independently before serving the same
// synthetic bytes on loopback. Leave every other source untouched.
const test = base.extend({
  page: async ({ page, browserName }, use) => {
    if (process.platform !== "win32" || browserName !== "webkit")
      return use(page);
    const wav = Buffer.from(await sampleAudio(6).arrayBuffer());
    if (await page.evaluate(probeReadingWav, wav.toString("base64")))
      return use(page);
    const server = createServer((req, res) => {
      if (req.url !== "/part.wav" || req.method !== "GET") {
        res.writeHead(404).end();
        return;
      }
      const { status, headers, body } = wavResponse(req.headers.range, wav);
      res.writeHead(status, { ...headers, "Content-Length": body.length });
      res.end(body);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const addr = server.address();
      if (!addr || typeof addr === "string") throw Error("No audio server");
      await page.addInitScript(
        ({ port, size }) => {
          const original = URL.createObjectURL.bind(URL);
          URL.createObjectURL = (source) =>
            source instanceof File &&
            source.name === "Device recording.wav" &&
            source.type === "audio/wav" &&
            source.size === size
              ? `http://127.0.0.1:${port}/part.wav`
              : original(source);
        },
        { port: addr.port, size: wav.length },
      );
      await use(page);
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    }
  },
});

test(
  "recorded audio has a separate resumable draft without overwriting " +
    "file import",
  async ({ page }) => {
    await page.goto("/qa/capture-import.html");
    await page.getByRole("button", { name: "Open recorded audio" }).click();
    await expect(
      page.getByText("Device recording.wav", { exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Transcribe and preview" }).click();
    await page.getByLabel("Passage 1 · 0.0s").fill("晴れです。");
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "Open file import" }).click();
    await expect(
      page.getByRole("heading", { name: "Check the transcript" }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Device recording.wav", { exact: true }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Close Add a book" }).click();
    await page.getByRole("button", { name: "Open recorded audio" }).click();
    await expect(page.getByLabel("Passage 1 · 0.0s")).toHaveValue("晴れです。");
  },
);

test("seeks and stops adjacent passages without losing corrections", async ({
  page,
}, info) => {
  await page.goto("/qa/capture-import.html");
  const press = (name: string) =>
    page.getByRole("button", { name, exact: true }).click();
  await press("Open recorded audio");
  await press("Transcribe and preview");
  const first = page.getByLabel("Passage 1 · 0.0s");
  await first.fill("晴れです。");
  const audio = page.locator("audio");
  const position = () => audio.evaluate((a: HTMLAudioElement) => a.currentTime);
  await expect(audio).toHaveCount(1);
  await press("Play passage 1");
  await expect.poll(position).toBeGreaterThan(0);
  await press("Play passage 2");
  await expect.poll(position).toBeGreaterThanOrEqual(2.4);
  await press("Pause passage 2");
  await expect(audio).toHaveJSProperty("paused", true);
  await expect(page.getByText("Passage 2 · 2.4s – 5.2s")).toBeVisible();
  const slider = page.getByRole("slider", { name: "Seek preview" });
  await slider.focus();
  await slider.press("Home");
  await expect(slider).toHaveValue("2.4");
  await expect(audio).toHaveJSProperty("seeking", false);
  await expect.poll(position).toBeCloseTo(2.4, 1);
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("2.41");
  await expect.poll(position).toBeCloseTo(2.41, 1);
  await page.screenshot({ path: info.outputPath("excerpt.png") });
  await page.evaluate(() => {
    document.body.dataset.coast = "light";
  });
  await page.screenshot({ path: info.outputPath("light.png") });
  const controls = page.getByRole("region", { name: "Local preview" });
  expect(await controls.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
    true,
  );
  await press("Play preview");
  await expect.poll(position).toBeGreaterThan(2.5);
  await expect.poll(position, { timeout: 9000 }).toBeCloseTo(2.4, 1);
  await expect(audio).toHaveJSProperty("paused", true);
  await press("Play passage 1");
  await press("Stop preview");
  await expect(slider).toHaveValue("0");
  await expect.poll(position).toBe(0);
  await expect(first).toHaveValue("晴れです。");
  await press("Play passage 2");
  await press("Discard draft");
  await expect(audio).toHaveCount(0);
  await press("Keep draft");
  await expect(first).toHaveValue("晴れです。");
});

test("replaying a clip keeps the draft selection and typing focus", async ({
  page,
}, info) => {
  await page.goto("/qa/capture-import.html");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const press = (name: string) =>
    info.project.use.hasTouch ? button(name).tap() : button(name).click();
  await press("Open recorded audio");
  await press("Transcribe and preview");
  const input = page.getByLabel("Passage 1 · 0.0s");
  await input.fill("今は雨です。");
  await input.evaluate((field: HTMLTextAreaElement) =>
    field.setSelectionRange(2, 3),
  );
  for (const label of ["Play passage 1", "Play passage 2", "Stop preview"]) {
    await press(label);
    await expect(page.locator("audio")).toHaveJSProperty(
      "paused",
      label === "Stop preview",
    );
    await expect(input).toBeFocused();
    await expect(input).toHaveValue("今は雨です。");
    await expect(input).toHaveJSProperty("selectionStart", 2);
    await expect(input).toHaveJSProperty("selectionEnd", 3);
  }
  await page.keyboard.insertText("晴れ");
  await expect(input).toHaveValue("今は晴れです。");
  await button("Play passage 1").focus();
  await page.keyboard.press("Enter");
  await expect(button("Pause passage 1")).toBeFocused();
});

test("a denied preview can retry and closing releases playback", async ({
  page,
}) => {
  await page.addInitScript(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      HTMLMediaElement.prototype.play = play;
      return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
    };
  });
  await page.goto("/qa/capture-import.html");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Open recorded audio").click();
  await button("Transcribe and preview").click();
  await button("Play passage 1").click();
  await expect(page.getByText(/Playback blocked/)).toBeVisible();
  await button("Play passage 1").click();
  await expect(page.locator("audio")).toHaveJSProperty("paused", false);
  await button("Save for later").click();
  await expect(page.locator("audio")).toHaveCount(0);
});
