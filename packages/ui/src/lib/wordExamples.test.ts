import { expect, it, vi } from "vitest";
import { loadWordExamples, parseWordExamples } from "./wordExamples";
import type { WatchReviewItem } from "./watchReview";

const cloud = vi.hoisted(() => ({
  baseUrl: "https://cloud.test",
  token: "learner-a",
  aiChat: vi.fn(),
}));
vi.mock("./instances", () => ({ api: cloud }));
const item = {
  focus: "雨",
  lang: "ja",
  episodeId: "ep",
  lineText: "雨が降る。",
} as WatchReviewItem;
const details = {
  examples: [{ japanese: "雨が降った。", english: "It rained." }],
  explanation: "Rain is the subject.",
};

it("requires both languages and a contextual explanation", () => {
  expect(parseWordExamples(JSON.stringify(details))).toEqual(details);
  expect(() =>
    parseWordExamples('{"explanation":"Rain.","examples":[]}'),
  ).toThrow();
  expect(() =>
    parseWordExamples('{"explanation":"Rain.","examples":[{"japanese":"雨"}]}'),
  ).toThrow();
});

it("retries failures and reuses successes per account", async () => {
  cloud.aiChat
    .mockResolvedValueOnce({ truncated: true, text: JSON.stringify(details) })
    .mockResolvedValue({ truncated: false, text: JSON.stringify(details) });
  await expect(loadWordExamples(item)).rejects.toThrow("cut short");
  const pending = loadWordExamples(item);
  expect(loadWordExamples(item)).toBe(pending);
  await expect(pending).resolves.toEqual(details);
  await loadWordExamples(item);
  cloud.token = "learner-b";
  await loadWordExamples(item);
  expect(cloud.aiChat).toHaveBeenCalledTimes(3);
});
