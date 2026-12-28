import { expect, test } from "@playwright/test";
import * as shelf from "../../../../packages/ui/src/lib/reviewEpisodeShelf";

test("pipeline review looks up a sentence with a mocked API", async ({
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
    reason: "Synthetic vocabulary",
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
    if (path === "/v2/watch-review/episodes") {
      const params = url.searchParams;
      return route.fulfill({
        json: shelf.legacyShelfPage(
          [item],
          {
            lang: params.get("lang") ?? "ja",
            all: params.get("all") === "true",
            shows: params.get("shows") === "true",
            q: params.get("q") ?? "",
            show: params.get("show") ?? undefined,
            episode: params.get("episode") ?? undefined,
            after: params.get("after") ?? undefined,
            ids: JSON.parse(params.get("ids") ?? "null") ?? undefined,
            limit: Number(params.get("limit") ?? 12),
          },
          Date.now(),
        ),
      });
    }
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
  await page
    .getByRole("button", { name: "Vocabulary QA", exact: true })
    .click();
  await page.getByRole("button", { name: /Review Vocabulary QA/ }).click();
  const start = page.getByRole("button", { name: /Review cards/ });
  const answer = page.getByRole("button", { name: "Show answer" });
  await expect(start.or(answer)).toBeVisible();
  if (await start.isVisible()) await start.click();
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
