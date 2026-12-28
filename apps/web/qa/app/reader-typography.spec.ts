import { openBookImport } from "../openBookImport";
import { expect, test } from "@playwright/test";

test("large type preserves the title and all four filters", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/qa/reading.html");
  await page.addStyleTag({
    content:
      ".reading-home h1{font-size:48px}" +
      ".reading-primary,.reading-toolbar .reading-tabs button{font-size:26px}",
  });
  const heading = page.getByRole("heading", { name: "Library", exact: true });
  expect(
    await heading.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  const filters = page.getByRole("group", { name: "Reading status" });
  const buttons = filters.getByRole("button");
  await expect(buttons).toHaveCount(4);
  const tops = [];
  for (const button of await buttons.all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    tops.push((await button.boundingBox())!.y);
  }
  expect(tops[0]).toBe(tops[1]);
  expect(tops[2]).toBe(tops[3]);
  expect(tops[2]).toBeGreaterThan(tops[0]);
});

test("opening and closing brackets stay with a wrapped Japanese name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/qa/reading.html");
  await openBookImport(page);
  const name = "ヴァイオレット";
  const text = "（" + name + "）";
  await page.getByLabel("Text or aligned transcript").setInputFiles({
    name: "Name.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        title: "Name",
        lang: "ja",
        sentences: [{ text, words: [{ text: name, lemma: name }] }],
      }),
    ),
  });
  await page.getByRole("button", { name: "Add to my library" }).click();
  await page.addStyleTag({
    content: ".reading-passage > p {font-size:40px;width:6em}",
  });
  const passage = page.locator(".reading-passage > p").first();
  await expect(passage).toHaveText(text);
  const lines = await passage.evaluate((p) => {
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const byLine = new Map<number, string>();
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const y = Math.round(range.getBoundingClientRect().top);
        byLine.set(y, (byLine.get(y) ?? "") + node.data[i]);
      }
    }
    return [...byLine.values()];
  });
  expect(lines.length).toBeGreaterThan(1);
  expect(lines).not.toContain("（");
  expect(lines).not.toContain("）");
  await passage.getByRole("button", { name: name + ": look up" }).click();
  await expect(page.getByRole("dialog", { name, exact: true })).toBeVisible();
});
