import { test, expect } from "@playwright/test";
import path from "node:path";

test("exports the original text and alignment as valid JSON", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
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
  test.skip(
    !process.env.RUN_READING_MODEL_QA,
    "Requires the local original speech QA fixture",
  );
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await page
    .getByRole("button", { name: "Reader settings", exact: true })
    .click();
  await page.getByText("Audiobook", { exact: true }).click();
  await page
    .getByLabel("Replace audio on this device", { exact: true })
    .setInputFiles(path.resolve("../../.test-runtime/reading/speech.wav"));
  await page
    .getByRole("button", { name: "Close Reader settings", exact: true })
    .click();
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.duration),
    )
    .toBeGreaterThan(1);
  const duration = await page
    .locator("audio")
    .evaluate((a: HTMLAudioElement) => a.duration);
  expect(duration).not.toBe(12);
  await page.getByRole("button", { name: "Back to reading library" }).click();
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
  await expect
    .poll(() =>
      page.locator("audio").evaluate((a: HTMLAudioElement) => a.duration),
    )
    .toBeCloseTo(duration, 2);
});

test("a host file-export failure is visible and the reader can retry", async ({
  page,
}) => {
  await page.goto("/qa/reading.html?failFileExport=once");
  await page.getByRole("button", { name: /雨上がりの散歩/ }).click();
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
