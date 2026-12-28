import { test, expect } from "@playwright/test";
import { sampleAudio } from "../sampleAudio";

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
