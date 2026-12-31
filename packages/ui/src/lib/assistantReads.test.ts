import { beforeEach, expect, it, vi } from "vitest";
import { assistantSession, denied, type ApprovedQuery } from "./assistantReads";
import { indexPassage } from "./transcriptSearch";
import { notifyKnowledgeChanged } from "./knowledgeChanges";

const data = vi.hoisted(() => ({
  api: { token: "dev:one", baseUrl: "http://local", wordsList: vi.fn() },
  library: vi.fn(),
  open: vi.fn(),
  history: vi.fn(),
}));
vi.mock("./instances", () => ({ api: data.api }));
vi.mock("./readingRepository", () => ({
  ReadingRepository: class {
    scope = data.api.token;
    cache = {};
    async listCached() {
      return { books: [] };
    }
  },
  readingAccountScope: () => data.api.token,
}));
vi.mock("./libraryPassages", () => ({
  localPassages: data.library,
  passageDestination: data.open,
}));
vi.mock("./wordHistory", () => ({
  historyCache: () => ({ load: data.history }),
  timeline: (rows: unknown[]) => rows,
}));
const query: ApprovedQuery = {
  name: "search_library",
  query: "猫",
  offset: 0,
  id: "q",
};
beforeEach(() => {
  vi.resetAllMocks();
  data.api.token = "dev:one";
  data.api.baseUrl = "http://local";
});
it("denies each private category before looking up any data", async () => {
  const session = assistantSession("ja", denied);
  for (const name of Object.keys(denied)) {
    expect(
      await session.read({ ...query, name: name as ApprovedQuery["name"] }),
    ).toBeUndefined();
  }
  expect(data.library).not.toHaveBeenCalled();
  expect(data.history).not.toHaveBeenCalled();
  expect(data.api.wordsList).not.toHaveBeenCalled();
  session.revoke();
});

function track(id: string, count = 1) {
  return {
    id,
    title: id,
    lines: Array.from({ length: count }, (_, i) =>
      indexPassage(
        {
          text: "猫" + i,
          sourceCue: { index: i, startMs: i * 4000, endMs: i * 4000 + 500 },
          ...(i ? { startMs: i * 500, endMs: i * 500 + 500 } : {}),
        },
        i,
        "ja",
      ),
    ),
  };
}

it("keeps paging stable when recent sources change order", async () => {
  const a = track("A", 5);
  const b = track("B", 2);
  data.library
    .mockResolvedValueOnce({ sources: [a, b] })
    .mockResolvedValueOnce({ sources: [b, a] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const first = await session.read(query);
  const second = await session.read({ ...query, offset: 5 });
  expect(first?.rows).toHaveLength(5);
  expect(first?.more).toBe(true);
  expect(second?.rows).toMatchObject([{ title: "B" }, { title: "B" }]);
  expect(second?.more).toBe(false);
  session.revoke();
});

it("excludes the displayed title before slicing search pages", async () => {
  const displayed = "長".repeat(120);
  const excluded = track("A", 30);
  excluded.title = displayed + "い題名";
  data.library.mockResolvedValue({ sources: [excluded, track("B")] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const initial = await session.read(query);
  expect(initial?.rows[0]).toMatchObject({ title: displayed });
  const next = await session.read({ ...query, excludeTitle: displayed });
  expect(next?.more).toBe(false);
  expect(next?.rows).toMatchObject([{ title: "B" }]);
  session.revoke();
});

it("distinguishes raw subtitles from a captured range", async () => {
  data.library.mockResolvedValueOnce({ sources: [track("A", 2)] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const result = await session.read(query);
  expect(result?.rows).toMatchObject([
    { quote: "猫0", startMs: 0, endMs: 500, hasAudioTiming: false },
    { quote: "猫1", startMs: 4000, endMs: 4500, hasAudioTiming: true },
  ]);
  session.revoke();
});

it("keeps the matched word visible even late in a long line", async () => {
  const source = track("Late");
  source.lines[0] = indexPassage(
    { text: "朝".repeat(450) + "猫" + "夜".repeat(250) },
    0,
    "ja",
  );
  data.library.mockResolvedValueOnce({ sources: [source] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const answer = await session.read(query);
  const quote = (answer!.rows[0] as { quote: string }).quote;
  expect(quote.length).toBeLessThanOrEqual(360);
  expect(quote).toContain("猫");
  session.revoke();
});

it.each([
  ["ねこ", "朝".repeat(450), "ネコ", "Text", "ja"],
  ["猫", "　".repeat(450), "猫", "Text", "ja"],
  ["カフェ", "㍻".repeat(310), "ｶﾌｪ", "Text", "ja"],
  ["ベンチ", "ﾍﾞ".repeat(380), "ﾍﾞﾝﾁ", "Text", "ja"],
  ["a café", "x   ".repeat(300), "Ａ   Cafe\u0301", "Text", "en"],
  ["春…秋", "🌷".repeat(240), "春と夏と秋", "Pattern", "ja"],
  ["食べる", "朝".repeat(470), "食べた", "Base form", "ja"],
  ["hablar", "ayer ".repeat(100), "hablamos", "Base form", "es"],
])(
  "quotes the original match for %s in a long cue",
  async (term, prefix, expected, matchedBy, lang) => {
    const source = track("Long");
    const text = prefix + expected + "🌿".repeat(225);
    const line = indexPassage(
      {
        text,
        sourceCue: { index: 12, startMs: 18000, endMs: 19000 },
        startMs: 4000,
        endMs: 5000,
      },
      2,
      lang,
    );
    source.lines = [line];
    data.library.mockResolvedValueOnce({ sources: [source] });
    const session = assistantSession(lang, { ...denied, search_library: true });
    const answer = await session.read({ ...query, query: term });
    const row = answer!.rows[0] as { quote: string; ref: string };
    expect(row.quote).toContain(expected);
    expect(text).toContain(row.quote);
    expect(row.quote.length).toBeLessThanOrEqual(360);
    expect(row.quote).not.toMatch(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u);
    expect(row).toMatchObject({ matchedBy, startMs: 18000, endMs: 19000 });
    await session.citation(row.ref)!();
    expect(data.open).toHaveBeenCalledWith(
      expect.anything(),
      source,
      expect.objectContaining({ index: 2, startMs: 4000, text }),
    );
    session.revoke();
  },
);

it.each([
  ["es", "hablar", "hablamos"],
  ["ja", "来る", "来た"],
])(
  "centers an annotated %s example on its source token",
  async (lang, key, word) => {
    const source = track("Annotated");
    const parts = [
      { text: "🌸".repeat(225), lemma: key, reportable: false },
      { text: "昨日 ", lemma: "昨日" },
      { text: word, lemma: key },
      { text: "🌿".repeat(225) },
    ];
    const text = parts.map((token) => token.text).join("");
    source.lines = [indexPassage({ text }, 0, lang, parts)];
    data.library.mockResolvedValueOnce({ sources: [source] });
    const session = assistantSession(lang, { ...denied, search_library: true });
    const answer = await session.read({ ...query, query: key });
    expect(answer?.rows).toMatchObject([
      { matchedBy: "Base form", quote: expect.stringContaining(word) },
    ]);
    session.revoke();
  },
);

it("revokes references even if the first learner signs back in", async () => {
  data.library.mockResolvedValue({ sources: [track("Night")] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const answer = await session.read(query);
  const { ref } = answer!.rows[0] as { ref: string };
  const open = session.citation(ref)!;
  data.api.token = "";
  notifyKnowledgeChanged();
  data.api.token = "dev:one";
  notifyKnowledgeChanged();
  expect(session.citation(ref)).toBeUndefined();
  await expect(open()).rejects.toBeTruthy();
  await expect(session.read(query)).rejects.toBeTruthy();
  expect(data.open).not.toHaveBeenCalled();
});

it("finds the exact word beyond the first page of substring hits", async () => {
  const session = assistantSession("ja", { ...denied, review_summary: true });
  data.api.wordsList
    .mockResolvedValueOnce({
      words: [{ lemma: "子猫", exposures: 5 }],
      total: 2,
      limit: 1,
      offset: 0,
    })
    .mockResolvedValueOnce({
      words: [{ lemma: "猫", exposures: 2, dueAtMs: 1024 }],
      total: 2,
      limit: 1,
      offset: 1,
    });
  const result = await session.read({ ...query, name: "review_summary" });
  expect(result?.rows).toEqual([{ exposures: 2, dueAtMs: 1024 }]);
  expect(data.api.wordsList).toHaveBeenLastCalledWith(
    "ja",
    expect.objectContaining({ q: "猫", offset: 1 }),
  );
  session.revoke();
});

it("reports a capped summary search separately from no match", async () => {
  const session = assistantSession("ja", { ...denied, review_summary: true });
  const summary = { ...query, name: "review_summary" as const };
  const words = Array.from({ length: 200 }, (_, i) => ({ lemma: "猫" + i }));
  data.api.wordsList.mockResolvedValue({ words, total: 1001 });
  await expect(session.read(summary)).rejects.toThrow(/Too many matches/);
  expect(data.api.wordsList).toHaveBeenCalledTimes(5);
  expect(data.api.wordsList).toHaveBeenLastCalledWith(
    "ja",
    expect.objectContaining({ limit: 200, offset: 800 }),
  );
  data.api.wordsList.mockResolvedValue({ words: [], total: 0 });
  expect(await session.read(summary)).toMatchObject({ rows: [], more: false });
  session.revoke();
});

it("retires old replay references without evicting newer ones", async () => {
  data.library.mockResolvedValue({ sources: [track("A", 51)] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const ids: string[] = [];
  for (let offset = 0; offset <= 50; offset += 5) {
    const page = await session.read({ ...query, offset });
    for (const row of page!.rows) ids.push((row as { ref: string }).ref);
  }
  expect(ids).toHaveLength(51);
  expect(session.citation(ids[0])).toBeUndefined();
  expect(session.citation(ids[1])).toBeTypeOf("function");
  expect(session.citation(ids[50])).toBeTypeOf("function");
  session.revoke();
  expect(session.citation(ids[50])).toBeUndefined();
});

it("clears exact citations on revocation", async () => {
  const source = {
    title: "Night",
    id: "recording",
    lines: Array.from({ length: 7 }, (_, index) =>
      indexPassage(
        {
          text: "猫",
          startMs: index * 1000,
          endMs: index * 1000 + 500,
          sourceCue: {
            index,
            startMs: index * 4000,
            endMs: index * 4000 + 500,
          },
        },
        index,
        "ja",
      ),
    ),
  };
  data.library.mockResolvedValue({ sources: [source] });
  const session = assistantSession("ja", { ...denied, search_library: true });
  const answer = await session.read(query);
  expect(answer?.more).toBe(true);
  expect(answer?.rows).toHaveLength(5);
  const second = answer!.rows[1] as { ref: string; startMs: number };
  expect(second.startMs).toEqual(4000);
  expect(data.open).not.toHaveBeenCalled();
  const play = session.citation(second.ref)!;
  await play();
  expect(data.open).toHaveBeenCalledWith(expect.anything(), source, {
    ...source.lines[1],
    match: "Text",
  });
  expect((await session.read({ ...query, offset: 5 }))?.rows).toHaveLength(2);
  expect((await session.read({ ...query, query: "missing" }))?.rows).toEqual(
    [],
  );
  session.revoke();
  expect(session.citation(second.ref)).toBeUndefined();
  await expect(play()).rejects.toBeTruthy();
  await expect(session.read(query)).rejects.toBeTruthy();
});

it("drops cloud reads after an account or permission change", async () => {
  for (const end of ["switch", "logout", "revoke"]) {
    data.api.token = "dev:one";
    const session = assistantSession("ja", { ...denied, review_summary: true });
    data.api.wordsList.mockImplementationOnce(async () => {
      if (end === "revoke") session.revoke();
      else data.api.token = end === "switch" ? "dev:other" : "";
      return { words: [{ lemma: "猫", exposures: 2 }] };
    });
    await expect(
      session.read({ ...query, name: "review_summary" }),
    ).rejects.toBeTruthy();
  }
});
