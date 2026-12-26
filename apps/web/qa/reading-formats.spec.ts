import { test, expect } from "@playwright/test";
import { openReadingImport } from "./openReadingImport";
import { mkdir } from "node:fs/promises";
import path from "node:path";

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
    await openReadingImport(page);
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
