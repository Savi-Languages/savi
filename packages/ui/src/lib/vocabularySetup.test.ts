import { afterEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import {
  inspectTargets,
  matureTargets,
  japaneseWord,
} from "./ankiKnowledgeSnapshot";
import {
  importVocabulary,
  checkCandidates,
  knownForImport,
  saveKnown,
} from "./vocabularySetup";
import type { WordListRow } from "./types";

afterEach(() => {
  api.setToken("");
  vi.restoreAllMocks();
});

it("distinguishes targets, sentences, duplicate and suspended cards", () => {
  const note = (Front: string, intervalDays: number, queue = 2) => ({
    fields: { Front },
    cards: [{ intervalDays, queue, reps: 4 }],
  });
  const notes = [
    note("赤い車です", 200),
    note("私は<b>仕事</b>がある", 180),
    note("<b>仕事</b>", 30),
    note("<b>学校</b>", 21),
    note("<b>時間</b>", 20),
    note("<b>本</b>", 300, -1),
    note("<b>子供</b>", 300, 1),
    note("<b>practice</b>", 300),
  ];
  expect(inspectTargets(notes)).toMatchObject({
    duplicates: 1,
    excluded: 5,
    unit: "notes",
  });
  expect(matureTargets(notes)).toEqual(["仕事", "学校"]);
  expect(matureTargets(notes, 180)).toEqual(["仕事"]);
  expect(japaneseWord("https://example.com")).toBe("");
});

it("checks spaced recognition before same-day repetition", () => {
  const rows = [
    { lemma: "学校", bucket: "word_box", exposureDays: 1, exposures: 100 },
    { lemma: "仕事", bucket: "word_box", exposureDays: 5, exposures: 5 },
    { lemma: "本", bucket: "known", exposureDays: 8, exposures: 8 },
  ].map((row) => ({ ...row, proficiency: 0.5 })) as WordListRow[];
  expect(checkCandidates(rows)).toEqual(["仕事", "学校"]);
});

it("stops mid-import if the account changes", async () => {
  api.setToken("dev:learner");
  const mark = vi.spyOn(api, "postEvents").mockImplementation(async () => {
    api.setToken("dev:other");
    return { stored: 2, maxSeq: 1 };
  });
  await expect(
    saveKnown(["仕事", "学校"], new AbortController().signal, vi.fn()),
  ).rejects.toThrow("Account changed");
  expect(mark).toHaveBeenCalledTimes(1);
});

it("excludes known and mature words across pages", async () => {
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { 時間: "known" },
  });
  const list = vi
    .spyOn(api, "wordsList")
    .mockImplementation(async (_, opts) => ({
      total: 2,
      offset: opts?.offset ?? 0,
      limit: 1,
      generatedAt: 1,
      words: [
        {
          lemma: opts?.offset ? "仕事" : "今日",
          bucket: "known",
        } as WordListRow,
      ],
    }));
  const known = await knownForImport(new AbortController().signal);
  expect([...known]).toEqual(["時間", "今日", "仕事"]);
  expect(list).toHaveBeenCalledTimes(2);
});

it("retries only the interrupted batch with the original IDs", async () => {
  api.setToken("dev:learner");
  const seen: string[] = [];
  const ids = new Map<string, string>();
  const push = vi
    .spyOn(api, "postEvents")
    .mockResolvedValueOnce({ stored: 100, maxSeq: 1 })
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce({ stored: 1, maxSeq: 2 });
  const signal = new AbortController().signal;
  const words = Array.from({ length: 101 }, (_, i) => String(i));
  const save = (lemma: string) => seen.push(lemma);
  await expect(saveKnown(words, signal, save, ids)).rejects.toThrow("offline");
  expect(seen).toHaveLength(100);
  await saveKnown(words.slice(100), signal, save, ids);
  expect(push.mock.calls[2][0].actions).toEqual([
    expect.objectContaining({
      id: ids.get("100"),
      lemma: "100",
      kind: "marked_known",
    }),
  ]);
  expect(push.mock.calls[1][0].actions).toEqual([
    expect.objectContaining({ id: ids.get("100") }),
  ]);
  expect(seen).toEqual(words);
});

it("accounts for rejected lines, normalized duplicates and cancelled reads", async () => {
  const file = new File(["学校\n仕事\n学校\n[sound:no.mp3]\n"], "study.txt");
  const controller = new AbortController();
  const result = await importVocabulary(file, controller.signal);
  expect(result).toMatchObject({
    duplicates: 1,
    excluded: 1,
    mature: ["学校", "仕事"],
  });
  const late = importVocabulary(file, controller.signal);
  controller.abort();
  await expect(late).rejects.toThrow();
});
