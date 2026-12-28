import { openBookImport } from "../openBookImport";
import { test, expect } from "@playwright/test";

test(
  "preview uses the real JMdict dictionary for words outside the sample " +
    "set",
  async ({ page }) => {
    test.skip(
      process.env.SAVI_READING_DICTIONARY !== "1",
      "Run with the local dictionary worker enabled",
    );
    test.setTimeout(120_000);
    const dictionaryReady = { timeout: 60_000 };
    await page.goto("/qa/reading.html");
    await openBookImport(page);
    await page
      .getByLabel("Text or aligned transcript", { exact: true })
      .setInputFiles({
        name: "Travel.txt",
        mimeType: "text/plain",
        buffer: Buffer.from("旅行しない方がいいかもしれないと思いました。"),
      });
    await page
      .getByRole("button", { name: "Add to my library", exact: true })
      .click();
    await page
      .getByRole("button", { name: "旅行: look up", exact: true })
      .click();
    const sheet = page.getByRole("dialog", { name: "旅行", exact: true });
    await expect(sheet).toContainText("りょこう", dictionaryReady);
    await expect(sheet).toContainText("travel");
    await expect(sheet).not.toContainText("No dictionary entry");
    await expect(sheet).not.toContainText("CommonNoun");
    await page.getByRole("button", { name: "Close 旅行", exact: true }).click();
    await page
      .getByRole("button", { name: "思い (おもい): look up", exact: true })
      .click();
    await expect(
      page.getByRole("dialog", { name: "思い", exact: true }),
    ).toContainText("to think", dictionaryReady);
  },
);

test(
  "real JMdict worker rejects account writes and preserves genuine " +
    "missing results",
  async ({ request }) => {
    test.skip(
      process.env.SAVI_READING_DICTIONARY !== "1",
      "Local dictionary worker required",
    );
    const call = (path: string, body = {}) =>
      request.post("/__qa/reading-study", { data: { path, body } });
    const blocked = await call("/v2/events", { events: [] });
    expect(blocked.status()).toBe(400);
    const unknown = await call(
      "/v2/dict/ja/not-a-japanese-dictionary-word-84712",
    );
    expect(unknown.status()).toBe(200);
    expect((await unknown.json()).entries).toEqual([]);
    const card = await call("/v2/review/card", {
      episodeId: "isolated-preview",
      lineText: "旅行に行く。",
      term: "旅行",
    });
    expect(card.status()).toBe(200);
    const data = await card.json();
    expect(data.enriched).toBe(false);
    expect(data.html).toContain("りょこう");
    const ai = await call("/v2/review/card", {
      episodeId: "isolated-preview",
      lineText: "旅行に行く。",
      term: "旅行",
      enrich: true,
    });
    expect(ai.status()).toBe(503);
  },
);
