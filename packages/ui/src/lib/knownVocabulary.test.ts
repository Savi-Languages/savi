// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  get: vi.fn(),
  revision: 0,
  api: {
    baseUrl: "https://qa.invalid",
    token: "dev:a",
    getJson: null as unknown,
  },
}));
vi.mock("./instances", () => ({
  api: {
    get baseUrl() {
      return state.api.baseUrl;
    },
    get token() {
      return state.api.token;
    },
    getJson: state.get,
  },
}));
vi.mock("./knowledgeChanges", () => ({
  knowledgeRevision: () => state.revision,
}));
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  state.api.token = "dev:a";
  state.revision = 0;
});
const annotation = {
  lang: "ja",
  lines: [
    {
      index: 0,
      tokens: [
        { text: "食べない", lemma: "食べる", reportable: true },
        { text: "食べ物", lemma: "食べ物", reportable: true },
        { text: "ました", lemma: "ます", reportable: false },
      ],
    },
  ],
};
it(
  "caches canonical labels offline across restart without changing " +
    "compounds or auxiliaries",
  async () => {
    let m = await import("./knownVocabulary");
    state.get.mockResolvedValue({
      revision: 1,
      entries: { 食べる: "known", ます: "known" },
    });
    await m.refreshKnownVocabulary();
    expect(
      m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
    ).toBe("known");
    vi.resetModules();
    m = await import("./knownVocabulary");
    state.get.mockRejectedValue(Error("offline"));
    await m.refreshKnownVocabulary();
    const tokens = m.applyKnownVocabulary(annotation as never).lines[0].tokens;
    expect(tokens[0].status).toBe("known");
    expect(tokens[1].status).toBeUndefined();
    expect(tokens[2].status).toBeUndefined();
    expect(state.get.mock.calls.at(-1)?.[0]).toContain("previous=1");
    state.api.token = "dev:b";
    expect(
      m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
    ).toBeUndefined();
  },
);
it(
  "coalesces reads and refreshes learning corrections without downloading " +
    "unchanged entries",
  async () => {
    const m = await import("./knownVocabulary");
    state.get.mockResolvedValue({ revision: 1, entries: { 食べる: "known" } });
    await Promise.all([m.refreshKnownVocabulary(), m.refreshKnownVocabulary()]);
    expect(state.get).toHaveBeenCalledTimes(1);
    state.revision++;
    state.get.mockResolvedValue({
      revision: 2,
      entries: { 食べる: "word_box" },
    });
    await m.refreshKnownVocabulary();
    expect(
      m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
    ).toBe("studied");
    state.revision++;
    state.get.mockResolvedValue({ revision: 2 });
    await m.refreshKnownVocabulary();
    expect(
      m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
    ).toBe("studied");
  },
);
it("fences late responses from another account", async () => {
  const m = await import("./knownVocabulary");
  let done!: (v: unknown) => void;
  state.get.mockImplementation(() => new Promise((r) => (done = r)));
  const pending = m.refreshKnownVocabulary();
  state.api.token = "dev:b";
  done({ revision: 3, entries: { 食べる: "known" } });
  await pending;
  expect(localStorage.length).toBe(0);
  expect(
    m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
  ).toBeUndefined();
});

it(
  "undo removes an earlier " +
    "overlay instead " +
    "of preserving stale " +
    "known labels",
  async () => {
    const m = await import("./knownVocabulary");
    state.get.mockResolvedValue({ revision: 1, entries: { 食べる: "known" } });
    await m.refreshKnownVocabulary();
    const first = m.applyKnownVocabulary(annotation as never);
    state.revision++;
    state.get.mockResolvedValue({ revision: 2, entries: {} });
    await m.refreshKnownVocabulary();
    expect(
      m.applyKnownVocabulary(first).lines[0].tokens[0].status,
    ).toBeUndefined();
  },
);

it(
  "remembers a rejected oversized revision across restarts while retaining " +
    "old labels",
  async () => {
    let m = await import("./knownVocabulary");
    state.get.mockResolvedValue({ revision: 1, entries: { 食べる: "known" } });
    await m.refreshKnownVocabulary();
    state.revision++;
    state.get.mockResolvedValue({
      revision: 2,
      entries: Object.fromEntries(
        Array.from({ length: 20_001 }, (_, i) => ["word" + i, "known"]),
      ),
    });
    await m.refreshKnownVocabulary();
    vi.resetModules();
    m = await import("./knownVocabulary");
    state.get.mockResolvedValue({ revision: 2 });
    await m.refreshKnownVocabulary();
    expect(state.get.mock.calls.at(-1)?.[0]).toContain("previous=2");
    expect(
      m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
    ).toBe("known");
    state.revision++;
    state.get.mockResolvedValue({
      revision: 3,
      entries: { 食べる: "word_box" },
    });
    await m.refreshKnownVocabulary();
    expect(
      m.applyKnownVocabulary(annotation as never).lines[0].tokens[0].status,
    ).toBe("studied");
  },
);
