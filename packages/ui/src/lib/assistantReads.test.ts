import { beforeEach, expect, it, vi } from "vitest";
import { assistantSession, denied, type ApprovedQuery } from "./assistantReads";
import { indexPassage } from "./transcriptSearch";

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
