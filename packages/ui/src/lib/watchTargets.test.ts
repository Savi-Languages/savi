import { expect, it, vi } from "vitest";
import type { WatchReviewItem } from "./watchReview";
import { rememberTargets, savedTargets } from "./watchTargets";
vi.mock("./watchReview", () => ({ watchReviewRequest: vi.fn() }));

const base = {
  id: "parent",
  lang: "ja",
  episodeId: "E1",
  focus: "夕暮れ",
  lineStartMs: 120,
  lineText: "夕暮れの灯台",
} as WatchReviewItem;
const child = {
  ...base,
  id: "child",
  focus: "灯台",
  dueAtMs: Date.now() + 60000,
};
it("scopes saved words to an account and source line", () => {
  rememberTargets("first", base, [child]);
  expect(savedTargets("first", base, [])).toEqual(["灯台"]);
  expect(savedTargets("second", base, [])).toEqual([]);
  expect(savedTargets("first", { ...base, lineStartMs: 200 }, [])).toEqual([]);
  expect(savedTargets("first", { ...base, episodeId: "E2" }, [])).toEqual([]);
});
it("matches untimed text and excludes inactive cards", () => {
  const item = { ...base, textTiming: "untimed" as const, lineStartMs: 0 };
  const saved = { ...child, textTiming: item.textTiming, lineStartMs: 0 };
  const rows = [
    item,
    { ...saved, focus: "時", lineText: "別の時" },
    { ...saved, focus: "町", dismissed: true },
    { ...saved, focus: "見る", state: "candidate" as const },
    { ...saved, focus: "夏", learningKind: "listening" as const },
    { ...saved, lineText: "　夕暮れの灯台 " },
  ];
  expect(savedTargets(null, item, rows)).toEqual(["灯台"]);
});
