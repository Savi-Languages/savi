import { test, expect } from "@playwright/test";
import { sampleAudio } from "../sampleAudio";
import { openBookImport } from "../openBookImport";

test("exports the original text and alignment as valid JSON", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Manage book", { exact: true }).click();
  const downloadEvent = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export text and alignment", exact: true })
    .click();
  const download = await downloadEvent;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  expect(data.title).toBe("雨上がりの散歩");
  expect(data.sentences).toHaveLength(60);
  expect(data.sentences[0].text).toBe("雨が止んだ。");
  expect(data.sentences[0].startMs).toBe(0);
  expect(data.sentences[0].endMs).toBe(3000);
  expect(Object.keys(data).sort()).toEqual([
    "author",
    "lang",
    "sentences",
    "title",
  ]);
});

test("portable JSON preserves only the legacy capture marker", async ({
  page,
}) => {
  const sourceCue = { index: 7, startMs: 8100, endMs: 9600 };
  const sentence = { text: "朝です。", startMs: 0, endMs: 1500, sourceCue };
  const title = "Portable morning";
  const raw = JSON.stringify({
    title,
    lang: "ja",
    author: "QA",
    id: "11111111-1111-4111-8111-111111111111",
    source: { captureId: "private-capture", episodeId: "private-episode" },
    chapters: [{ title: "One", sentence: 0, audioFileId: "private-audio" }],
    sentences: [sentence],
  });
  await page.goto("/qa/reading.html");
  await openBookImport(page);
  const sheet = page.getByRole("dialog", { name: "Add a book" });
  await sheet.getByLabel("Text or aligned transcript").setInputFiles({
    name: title + ".json",
    mimeType: "application/json",
    buffer: Buffer.from(raw),
  });
  await sheet.getByRole("button", { name: "Add to my library" }).click();
  await expect(page.getByRole("article", { name: "Book text" })).toContainText(
    sentence.text,
  );
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Book options").click();
  await button("Export text").click();
  await page.getByLabel("Format", { exact: true }).selectOption("json");
  await page.getByRole("switch", { name: "Include bookmarks" }).check();
  await button("Save or share").click();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: /Download a copy/ }).click();
  const download = await pending;
  const chunks: Buffer[] = [];
  for await (const part of (await download.createReadStream())!)
    chunks.push(Buffer.from(part));
  const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  expect(data).toEqual({
    title,
    lang: "ja",
    author: "QA",
    origin: "device-capture",
    chapters: [{ title: "One", sentence: 0 }],
    sentences: [sentence],
    bookmarks: [],
  });
});

test("replacement audio persists on the current device", async ({ page }) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Audiobook", { exact: true }).click();
  await page
    .getByLabel("Replace audio on this device", { exact: true })
    .setInputFiles({
      name: "replacement.wav",
      mimeType: "audio/wav",
      buffer: Buffer.from(await sampleAudio(3).arrayBuffer()),
    });
  await page
    .getByRole("button", { name: "Close Reader settings", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.duration),
    )
    .toBeCloseTo(3, 2);
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.duration),
    )
    .toBeCloseTo(3, 2);
});

test("a host file-export failure is visible and the reader can retry", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failFileExport=once");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page.getByRole("button", { name: "Book options" }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Manage book", { exact: true }).click();
  await page
    .getByRole("button", { name: "Export text and alignment", exact: true })
    .click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText(
    "Could not open the save sheet. Try exporting again.",
  );
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Export text and alignment", exact: true })
    .click();
  expect((await download).suggestedFilename().normalize("NFC")).toBe(
    "雨上がりの散歩.json",
  );
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveCount(0);
});

test("export options produce text without requesting translations", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("Book options").click();
  await button("Export text").click();
  await expect(page.getByLabel("Format", { exact: true })).toHaveValue("text");
  const english = page.getByRole("switch", {
    name: "Include English translations",
  });
  await english.check();
  await button("Save or share").click();
  await expect(page.getByText(/No English translations saved/)).toBeVisible();
  await english.uncheck();
  await button("Save or share").click();
  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: /Download a copy/ }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe("雨上がりの散歩.txt");
  const stream = await file.createReadStream();
  const parts: Buffer[] = [];
  for await (const chunk of stream!) parts.push(Buffer.from(chunk));
  const lines = Buffer.concat(parts).toString("utf8").split("\n");
  expect(lines[0]).toBe("雨が止んだ。");
  expect(lines).toHaveLength(60);
});
