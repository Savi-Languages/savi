import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import path from "node:path";

test("a mistaken attachment can be removed before importing", async ({
  page,
}) => {
  await page.goto("/qa/reading.html");
  await page.getByRole("button", { name: "＋ Add a book" }).click();
  const sheet = page.getByRole("dialog", { name: "Add a book" });
  const add = sheet.getByRole("button", { name: "Add to my library" });
  const text = sheet.getByLabel("Text or aligned transcript", { exact: true });
  const audio = sheet.getByLabel("Audiobook", { exact: true });
  const title = sheet.getByLabel("Title", { exact: true });
  await expect(add).toBeDisabled();
  await expect(title).toHaveCount(0);
  const file = {
    name: "Walk.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("雨が止んだ。"),
  };
  await text.setInputFiles(file);
  await title.fill("An evening walk");
  await audio.setInputFiles({
    name: "Other.wav",
    mimeType: "audio/wav",
    buffer: Buffer.from([0, 1]),
  });
  await expect(sheet.getByLabel("Align audio to this text on my computer"))
    .toHaveCount(0);
  await sheet.getByRole("button", { name: "Remove audiobook" }).click();
  await expect(audio).toBeFocused();
  await expect(sheet.getByText("Other.wav")).toHaveCount(0);
  await expect(sheet.getByText("Walk.txt")).toBeVisible();
  await sheet.getByRole("button", { name: "Remove text or aligned transcript" })
    .click();
  await expect(text).toBeFocused();
  await expect(add).toBeDisabled();
  await text.setInputFiles(file);
  await expect(title).toHaveValue("An evening walk");
  await add.click();
  await expect(page.getByRole("heading", { name: "An evening walk" }))
    .toBeVisible();
  await expect(page.getByText("Add the audiobook on this device to listen."))
    .toBeVisible();
});

const cases = [
  { ext: "md", text: "# Morning\n\n雨が止んだ。\n猫がいます。" },
  {
    ext: "srt",
    text:
      "1\n00:00:00,000 --> 00:00:02,000\n雨が止んだ。\n\n2\n00:00:03,000 --> " +
      "00:00:05,000\n猫がいます。\n",
  },
  {
    ext: "json",
    text: JSON.stringify({
      title: "Morning",
      lang: "ja",
      chapters: [{ title: "Chapter one", sentence: 0 }],
      sentences: [
        { text: "雨が止んだ。", startMs: 0, endMs: 2000 },
        { text: "猫がいます。", startMs: 3000, endMs: 5000 },
      ],
    }),
  },
];
for (const sample of cases)
  test(`imports ${sample.ext} through the visible form`, async ({
    page,
  }, info) => {
    await page.routeWebSocket(
      (url) => url.hostname === "127.0.0.1",
      (ws) => ws.close(),
    );
    await page.goto("/qa/reading.html");
    await page.getByRole("button", { name: "＋ Add a book" }).click();
    await page
      .getByLabel("Text or aligned transcript", { exact: true })
      .setInputFiles({
        name: `Morning.${sample.ext}`,
        mimeType: "text/plain",
        buffer: Buffer.from(sample.text),
      });
    await page.getByRole("button", { name: "Add to my library" }).click();
    await expect(
      page.getByRole("heading", { name: "Morning", exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByRole("article", { name: "Book text" }),
    ).toContainText("猫がいます。");
    const dir = path.resolve(
      "../../.test-runtime/reading/visual",
      info.project.name,
    );
    await mkdir(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `format-${sample.ext}.png`) });
  });
