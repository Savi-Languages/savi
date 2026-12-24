import { expect, test } from "@playwright/test";

test("pipeline review looks up the sentence through the QA backend", async ({
  page,
}) => {
  const item = {
    id: "qa-card",
    lang: "ja",
    episodeId: "qa-episode",
    episodeTitle: "Synthetic episode",
    show: "Vocabulary QA",
    lineStartMs: 1000,
    lineEndMs: 3000,
    lineText: "食べました。",
    focus: "食べる",
    meaning: "to eat",
    kind: "learn",
    state: "scheduled",
    createdAtMs: 1,
    dueAtMs: 1,
    dismissed: false,
  };
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.hostname !== "127.0.0.1") return route.abort();
    if (!url.pathname.startsWith("/v2/")) return route.continue();
    if (req.headers().authorization !== "Bearer dev:review-qa")
      return route.fulfill({ status: 401 });
    const path = decodeURIComponent(url.pathname);
    if (path === "/v2/settings")
      return route.fulfill({ json: { settings: {} } });
    if (path === "/v2/watch-review")
      return route.fulfill({ json: { items: [item] } });
    if (path === "/v2/tokenize" && req.method() === "POST") {
      const { text, lang } = req.postDataJSON();
      if (text !== item.lineText || lang !== item.lang) return route.abort();
      const tokens = [
        { text: "食べ", lemma: "食べる", reading: "たべ" },
        { text: "ました。" },
      ];
      return route.fulfill({ json: { tokens } });
    }
    if (path === "/v2/dict/ja/食べる" && req.method() === "GET") {
      const entries = [
        { readings: ["たべる"], senses: [{ glosses: ["to eat"] }] },
      ];
      return route.fulfill({ json: { entries } });
    }
    return route.abort();
  });
  await page.goto("/qa/review-pipeline.html");
  await page.getByRole("button", { name: /Review Vocabulary QA/ }).click();
  await page.getByRole("button", { name: "Show answer" }).click();
  await expect(
    page.getByRole("button", { name: "Look up 食べ" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Look up 食べ" }).click();
  const panel = page.getByRole("complementary", { name: "Word definition" });
  await expect(panel).toContainText("たべる");
  await expect(panel).toContainText("to eat");
  await expect(page.getByText(/Word lookup unavailable/)).toHaveCount(0);
});
