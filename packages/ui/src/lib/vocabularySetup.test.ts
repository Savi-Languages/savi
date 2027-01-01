import { afterEach, expect, it, vi } from "vitest";
import { api } from "./instances";
import {
  inspectTargets,
  matureTargets,
  japaneseWord,
} from "./ankiKnowledgeSnapshot";
import {
  importVocabulary,
  previewVocabulary,
  checkCandidates,
  knownForImport,
  saveKnown,
} from "./vocabularySetup";
import type { WordListRow } from "./types";

afterEach(() => {
  api.setToken("");
  vi.restoreAllMocks();
});

it("keeps a large repeated target export independent of the preview", () => {
  const words = Array.from({ length: 151 }, (_, i) =>
    String.fromCharCode(0x4e00 + i),
  );
  const notes = [
    {
      fields: { Front: words.map((word) => "<b>" + word + "</b>").join(" ") },
      cards: Array(1000).fill({ intervalDays: 22, queue: 2, reps: 4 }),
    },
  ];
  expect(matureTargets(notes)).toEqual(words);
  expect(() => inspectTargets(notes)).toThrow(/Too many/);
});

it("counts a note with no cards separately from skipped cards", () => {
  const result = inspectTargets([{ fields: { Word: "雪" }, cards: [] }]);
  expect(result).toMatchObject({ excluded: 1, skippedCards: 0, mature: [] });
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

it("keeps cloze targets tied to their own card schedules", () => {
  const cards = [
    { ordinal: 0, intervalDays: 180, queue: 2, reps: 4 },
    { ordinal: 1, intervalDays: 21, queue: 2, reps: 2 },
    { ordinal: 2, intervalDays: 300, queue: -1, reps: 9 },
    { ordinal: 3, intervalDays: 180, queue: 2, reps: 0 },
  ];
  const Text =
    "{{c1::雨::rain}}と{{c2::学校}}と{{c3::<b>仕事</b>}}" +
    "{{c4::朝}}{{c1::時間}}{{c5::猫}}";
  const notes = [{ fields: { Text }, cards }];
  expect(matureTargets(notes, 180).sort()).toEqual(["時間", "雨"]);
  expect(matureTargets(notes).sort()).toEqual(["学校", "時間", "雨"]);
  expect(inspectTargets(notes)).toMatchObject({ duplicates: 0, excluded: 0 });
  const missing = [{ fields: { Text: "{{c9::空}}" }, cards }];
  expect(inspectTargets(missing)).toMatchObject({ mature: [], excluded: 1 });
});

it("finds a later eligible cloze without promoting a sibling", () => {
  const notes = [
    {
      fields: { Front: "{{c1::学校}}", Text: "{{c2::時間}}" },
      cards: [
        { ordinal: 0, intervalDays: 260, queue: -1, reps: 7 },
        { ordinal: 1, intervalDays: 25, queue: 2, reps: 3 },
      ],
    },
  ];
  expect(matureTargets(notes)).toEqual(["時間"]);
  expect(matureTargets(notes, 180)).toEqual([]);
});

it("keeps an explicit target ahead of secondary example fields", () => {
  const notes = [
    {
      fields: { Word: "雨", Sentence: "今日は{{c1::雪}}" },
      cards: [{ ordinal: 0, intervalDays: 30, queue: 2, reps: 4 }],
    },
  ];
  expect(matureTargets(notes)).toEqual(["雨"]);
});

it("normalizes lines and skips review-only words", async () => {
  api.setToken("dev:learner");
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { アメ: "known", " 仕事 ": "word_box" },
    review: { lang: "ja", dueAtMs: {} },
  });
  const list = vi.spyOn(api, "wordsList");
  const text = "ｱﾒ\n\nアメ\n仕事\n雨\n[private note]";
  const file = new File([text], "local.txt");
  const result = await previewVocabulary(file, new AbortController().signal);
  expect(result.mature).toEqual(["雨"]);
  expect(result.entries).toEqual([
    { source: 1, word: "アメ", reason: "Already known" },
    { source: 3, word: "アメ", reason: "Duplicate" },
    { source: 4, word: "仕事", reason: "In progress" },
    { source: 5, word: "雨" },
    { source: 6, reason: "No Japanese target" },
  ]);
  expect(await file.text()).toBe(text);
  expect(list).not.toHaveBeenCalled();
});

it("rejects an expired session before writing any word", async () => {
  api.setToken("qa." + btoa(JSON.stringify({ sub: "qa", exp: 1 })) + ".qa");
  const post = vi.spyOn(api, "postEvents").mockResolvedValue({
    stored: 1,
    maxSeq: 1,
  });
  await expect(
    saveKnown(["雨"], new AbortController().signal, vi.fn()),
  ).rejects.toThrow(/sign in/i);
  expect(post).not.toHaveBeenCalled();
});

it("requires complete known-list pages before offering a preview", async () => {
  const words = [{ bucket: "known", lemma: "学校" } as WordListRow];
  vi.spyOn(api, "wordsList").mockResolvedValue({
    total: 0,
    words,
    limit: 200,
    generatedAt: 1,
    offset: 0,
  });
  const signal = new AbortController().signal;
  await expect(knownForImport(signal, {})).rejects.toThrow("changed");
});

it("does not start a known-word lookup after cancellation", async () => {
  const buckets = vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: {},
  });
  const controller = new AbortController();
  controller.abort();
  await expect(knownForImport(controller.signal)).rejects.toThrow();
  expect(buckets).not.toHaveBeenCalled();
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

it("checks the session again before the next batch", async () => {
  api.setToken("dev:qa");
  const mark = vi.spyOn(api, "postEvents").mockImplementation(async () => {
    api.setToken("qa." + btoa(JSON.stringify({ sub: "qa", exp: 1 })) + ".qa");
    return { stored: 100, maxSeq: 100 };
  });
  const words = Array.from({ length: 101 }, (_, i) => String(i));
  const saved = vi.fn();
  await expect(
    saveKnown(words, new AbortController().signal, saved),
  ).rejects.toThrow(/sign in/i);
  expect(mark).toHaveBeenCalledTimes(1);
  expect(saved).toHaveBeenCalledTimes(100);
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

it("acknowledges only confirmed words from a short batch", async () => {
  api.setToken("dev:learner");
  const known = vi.fn();
  const push = vi.spyOn(api, "postEvents").mockResolvedValue({
    stored: 1,
    maxSeq: 1,
  });
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { 仕事: "known" },
  });
  vi.spyOn(api, "wordsList").mockResolvedValue({
    total: 0,
    offset: 0,
    limit: 200,
    generatedAt: 1,
    words: [],
  });
  const signal = new AbortController().signal;
  const ids = new Map<string, string>();
  await expect(saveKnown(["学校", "仕事"], signal, known, ids)).rejects.toThrow(
    "remaining entries",
  );
  expect(known.mock.calls).toEqual([["仕事"]]);
  await saveKnown(["学校"], signal, known, ids);
  expect(known.mock.calls).toEqual([["仕事"], ["学校"]]);
  expect(push.mock.calls[1][0].actions).toEqual([
    expect.objectContaining({ id: ids.get("学校"), lemma: "学校" }),
  ]);
});

it("counts rejects, normalized duplicates and cancelled reads", async () => {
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
