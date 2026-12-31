import { expect, it, vi } from "vitest";
import {
  loadWordExamples,
  needsPassageExplanation,
  parseWordExamples,
} from "./wordExamples";
import type { WatchReviewItem } from "./watchReview";

const cloud = vi.hoisted(() => ({
  baseUrl: "https://cloud.test",
  token: "learner-a",
  aiChat: vi.fn(),
}));
vi.mock("./instances", () => ({
  api: cloud,
  daemonApi: { hasBaseUrl: false },
}));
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

it("respects the order of repeated cues", () => {
  const saved = { ...item, context: ["雨。"] };
  expect(needsPassageExplanation(saved, "雨。\n[SELECTED LINE]\n")).toBe(false);
  expect(needsPassageExplanation(saved, "雨。\n[SELECTED LINE]\n雨。")).toBe(
    true,
  );
});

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

it("uses later lines and rejects an invented quote", async () => {
  const scene = "何色？\n[SELECTED LINE]\n瞳と同じ色です。";
  const reply = (evidence: string) => ({
    truncated: false,
    text: JSON.stringify({ ...details, evidence }),
  });
  cloud.aiChat
    .mockResolvedValueOnce(reply("王子様です。"))
    .mockResolvedValueOnce(reply("瞳と同じ色です。"));
  await expect(loadWordExamples(item, scene)).rejects.toThrow("passage");
  await expect(loadWordExamples(item, scene)).resolves.toMatchObject({
    evidence: "瞳と同じ色です。",
  });
  const input = JSON.parse(cloud.aiChat.mock.lastCall![0].messages[1].content);
  expect(input.context).toBe(scene);
});

it("keys examples by reading and UTF-16 position", async () => {
  const lineText = "🌅明日も明日";
  const repeated = { ...item, lineText, focus: "明日" };
  const answer = { truncated: false, text: JSON.stringify(details) };
  const first = { text: "明日", reading: "あした", offset: 2 };
  const other = { ...first, offset: 5 };
  cloud.aiChat.mockClear().mockResolvedValue(answer);
  await loadWordExamples(repeated, "", first);
  await loadWordExamples(repeated, "", other);
  const latest = { ...other, reading: "あす" };
  await loadWordExamples(repeated, "", latest);
  await loadWordExamples(repeated, "", latest);
  expect(cloud.aiChat).toHaveBeenCalledTimes(3);
  const sent = cloud.aiChat.mock.calls.map(
    ([call]) => JSON.parse(call.messages[1].content).occurrence,
  );
  expect(sent).toEqual([first, other, latest]);
});
