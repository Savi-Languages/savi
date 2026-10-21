import { beforeEach, expect, it, vi } from "vitest";
import type { TodayPrompt } from "./todayReview";
const mocks = vi.hoisted(() => ({
  api: { baseUrl: "https://cloud", token: "dev:a", getReviewSession: vi.fn(), postJson: vi.fn(), wordsBuckets: vi.fn() },
  queue: { enqueue: vi.fn(), pendingReviews: vi.fn(), pendingKnownWords: vi.fn() },
  drainSoon: vi.fn(), watch: vi.fn(),
  library: vi.fn(), saved: vi.fn(),
}));
vi.mock("./instances", () => mocks);
vi.mock("./watchReview", () => ({ watchReviewRequest: mocks.watch }));
vi.mock("./immersion", () => ({ immersionLibrary: mocks.library }));
vi.mock("./episodeDownloads", async importOriginal => ({ ...await importOriginal<typeof import("./episodeDownloads")>(), nativeEpisodeDownloads: () => ({ list: mocks.saved }) }));
import { loadToday, loadTodayDetails, pendingTodayEpisode, prepareTodayGrade, retryTodayEpisode, saveTodayGrade, todayScope, prepareTodayRemoval, saveTodayRemoval } from "./todayReviewClient";
const word: TodayPrompt = {
  owner: "word", id: "word:1", lang: "ja", target: "帰る", answer: "go home",
  card: { lemma: "帰る", direction: "production", urgency: 1, exploration: true, senses: [] },
  sense: { senseKey: "home", gloss: "go home", generated: false, urgency: 1, retrievability: .5 },
};
const episodeItem = { id: "episode/1", dueAtMs: 10, state: "scheduled", dismissed: false };
const episode = { ...word, owner: "episode", item: episodeItem } as unknown as TodayPrompt;
beforeEach(() => {
  vi.clearAllMocks();
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: vi.fn((key: string) => storage.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => storage.set(key, value)),
    removeItem: vi.fn((key: string) => storage.delete(key)),
  });
  mocks.api.token = "dev:a";
  mocks.api.baseUrl = "https://cloud";
  mocks.queue.enqueue.mockResolvedValue({});
  mocks.queue.pendingReviews.mockResolvedValue([]);
  mocks.queue.pendingKnownWords.mockResolvedValue(new Set());
  mocks.api.wordsBuckets.mockResolvedValue({ buckets: {} });
  mocks.api.getReviewSession.mockResolvedValue({ cards: [] });
  mocks.library.mockResolvedValue({ episodes: [], warnings: [] });
  mocks.saved.mockResolvedValue([]);
  mocks.watch.mockImplementation(async () => ({ items: [episodeItem] }));
});
it("includes saved mobile recordings and reports missing remote catalogs without preparing review", async () => {
  const saved = { captureId: "netflix_1", episodeId: "Example/S01E01", title: "S01E01", lang: "ja", audioRevision: "saved-revision" };
  mocks.saved.mockResolvedValue([saved]);
  mocks.library.mockResolvedValue({ episodes: [], warnings: ["Drive recordings are unavailable."] });
  const progress = vi.fn();
  await loadToday(todayScope(), "ja", "comprehension", progress);
  await vi.waitFor(() => expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({
    library: [expect.objectContaining({ id: saved.episodeId, captureId: saved.captureId, drive: saved })],
    warnings: ["Drive recordings are unavailable. The show list may be incomplete."], loadingSources: [],
  })));
  expect(mocks.library).toHaveBeenCalledWith({ prepareReview: false });
  expect(mocks.api.getReviewSession).toHaveBeenCalledExactlyOnceWith("ja", 20, "comprehension");
});
it("uses an explicitly saved revision over its remote twin while keeping local recordings", async () => {
  const remote = { captureId: "netflix_1", episodeId: "Show/one", title: "S01E01", lang: "ja", audioRevision: "remote" };
  const saved = { ...remote, audioRevision: "saved" };
  mocks.saved.mockResolvedValue([saved]);
  mocks.library.mockResolvedValue({ episodes: [
    { id: remote.episodeId, source: "drive", captureId: remote.captureId, drive: remote },
    { id: "Other/one", title: "Other", source: "daemon", lang: "ja" },
  ], warnings: [] });
  const progress = vi.fn();
  await loadToday(todayScope(), "ja", "comprehension", progress);
  await vi.waitFor(() => expect(progress).toHaveBeenLastCalledWith(expect.objectContaining({ library: [
    expect.objectContaining({ id: "Other/one", source: "daemon" }),
    expect.objectContaining({ id: remote.episodeId, drive: saved }),
  ] })));
});
it("removes words with a stable append-only known correction, never a grade or deletion", async () => {
  const removal = prepareTodayRemoval(todayScope(), word);
  await saveTodayRemoval(removal);
  await saveTodayRemoval(removal);
  expect(mocks.queue.enqueue.mock.calls[0]).toEqual(mocks.queue.enqueue.mock.calls[1]);
  expect(mocks.queue.enqueue).toHaveBeenLastCalledWith("flaggedWords", { account: "a", actions: [expect.objectContaining({ id: removal.actionId, kind: "marked_known", lang: "ja", lemma: "帰る", source: "review:today" })] }, expect.objectContaining({ id: removal.actionId }));
  expect(mocks.watch).not.toHaveBeenCalled();
});
it("removes episode items with their original known action and stable retry identity", async () => {
  const removal = prepareTodayRemoval(todayScope(), episode);
  await saveTodayRemoval(removal);
  expect(mocks.watch).toHaveBeenCalledWith("/episode%2F1", "PUT", { rating: "already_known", actionId: removal.actionId });
  expect(mocks.queue.enqueue).not.toHaveBeenCalled();
  mocks.api.token = "dev:b";
  await expect(saveTodayRemoval(removal)).rejects.toThrow("account changed");
});
it("combines pending known writes with acknowledged knowledge before offering a new batch", async () => {
  mocks.queue.pendingKnownWords.mockResolvedValue(new Set(["帰る"]));
  mocks.api.wordsBuckets.mockResolvedValue({ buckets: { "秩序": "known", "別": "word_box" } });
  const pool = await loadToday(todayScope(), "ja", "production");
  expect(pool.knownWords).toEqual(new Set(["帰る", "秩序"]));
});
it("does not offer stale cards when known status cannot be checked", async () => {
  mocks.api.wordsBuckets.mockRejectedValueOnce(Error("knowledge unavailable"));
  const progress = vi.fn();
  await expect(loadToday(todayScope(), "ja", "comprehension", progress)).rejects.toThrow("knowledge unavailable");
  expect(progress).not.toHaveBeenCalled();
});
it("replenishes a production batch when known words occupy the requested slots", async () => {
  mocks.api.wordsBuckets.mockResolvedValue({ buckets: { "帰る": "known" } });
  mocks.api.getReviewSession.mockResolvedValueOnce({ cards: [word.card] })
    .mockResolvedValueOnce({ cards: [word.card, { ...word.card, lemma: "別" }] });
  const result = await loadToday(todayScope(), "ja", "production", undefined, 1);
  expect(mocks.api.getReviewSession.mock.calls.map(c => c[1])).toEqual([1, 2]);
  expect(result.cards.map(c => c.lemma)).toContain("別");
});
it("writes word grades through the original outbox with exact identity and stable retry IDs", async () => {
  const grade = prepareTodayGrade(todayScope(), word, 3);
  await saveTodayGrade(grade);
  await saveTodayGrade(grade);
  expect(mocks.queue.enqueue.mock.calls[0]).toEqual(mocks.queue.enqueue.mock.calls[1]);
  expect(mocks.queue.enqueue.mock.calls[0][1].review).toMatchObject({
    lemma: "帰る", senseKey: "home", gloss: "go home", direction: "production", rating: 3, selection: "exploration",
  });
  expect(mocks.watch).not.toHaveBeenCalled();
});
it("retries the same episode action without admitting it or emitting a word grade", async () => {
  const grade = prepareTodayGrade(todayScope(), episode, 1);
  let first = true;
  mocks.watch.mockImplementation(async (path?: string) => {
    if (path && first) { first = false; throw Error("lost reply"); }
    return { items: [episodeItem] };
  });
  await expect(saveTodayGrade(grade)).rejects.toThrow("lost reply");
  await saveTodayGrade(grade);
  expect(mocks.watch.mock.calls[1]).toEqual(mocks.watch.mock.calls[3]);
  expect(mocks.watch).toHaveBeenLastCalledWith("/episode%2F1", "PUT", { rating: "again", actionId: grade.actionId });
  expect(mocks.queue.enqueue).not.toHaveBeenCalled();
});
it("rejects a prepared grade after account or backend changes", async () => {
  const grade = prepareTodayGrade(todayScope(), word, 3);
  mocks.api.token = "dev:b";
  await expect(saveTodayGrade(grade)).rejects.toThrow("account changed");
  mocks.api.token = "dev:a";
  mocks.api.baseUrl = "https://other";
  await expect(saveTodayGrade(grade)).rejects.toThrow("account changed");
  expect(mocks.queue.enqueue).not.toHaveBeenCalled();
});
it("recovers an uncertain episode grade after reopening with the original action ID", async () => {
  const scope = todayScope();
  const grade = prepareTodayGrade(scope, episode, 3);
  let first = true;
  mocks.watch.mockImplementation(async (path?: string) => {
    if (path && first) { first = false; throw Error("lost reply"); }
    return { items: [episodeItem] };
  });
  await expect(saveTodayGrade(grade)).rejects.toThrow();
  expect(pendingTodayEpisode(scope)).toEqual({ itemId: "episode/1", rating: 3, actionId: grade.actionId, dueAtMs: 10, reviews: 0 });
  mocks.api.token = "dev:b";
  expect(pendingTodayEpisode(todayScope())).toBeNull();
  await expect(retryTodayEpisode(scope)).rejects.toThrow("account changed");
  mocks.api.token = "dev:a";
  await expect(retryTodayEpisode(scope)).resolves.toBe("saved");
  expect(mocks.watch.mock.calls[1]).toEqual(mocks.watch.mock.calls[3]);
  expect(pendingTodayEpisode(scope)).toBeNull();
});
it("does not send an episode grade when its recovery receipt cannot be stored", async () => {
  vi.mocked(localStorage.setItem).mockImplementationOnce(() => { throw Error("storage full"); });
  await expect(saveTodayGrade(prepareTodayGrade(todayScope(), episode, 3))).rejects.toThrow("storage full");
  expect(mocks.watch).not.toHaveBeenCalled();
});
it("keeps a successful source usable and does not fetch Anki", async () => {
  mocks.watch.mockRejectedValueOnce(Error("offline"));
  const result = await loadToday(todayScope(), "ja", "comprehension");
  expect(result.warnings).toEqual(["Episode reviews could not load. Retry to include them."]);
  expect(mocks.api.getReviewSession).toHaveBeenCalledWith("ja", 20, "comprehension");
});
it("rejects late session data after account switches", async () => {
  let finish!: (v: unknown) => void;
  mocks.api.getReviewSession.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const loading = loadToday(todayScope(), "ja", "comprehension");
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  mocks.api.token = "dev:b";
  finish({ cards: [] });
  await expect(loading).rejects.toThrow("account changed");
});
it("reads the outbox before starting the server session request", async () => {
  let resolve!: (v: unknown[]) => void;
  mocks.queue.pendingReviews.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const loading = loadToday(todayScope(), "ja", "comprehension");
  expect(mocks.api.getReviewSession).not.toHaveBeenCalled();
  resolve([]);
  await loading;
  expect(mocks.api.getReviewSession).toHaveBeenCalledTimes(1);
});
it("publishes available episode items while vocabulary or recording metadata is still loading", async () => {
  let finish!: (v: unknown) => void;
  mocks.api.getReviewSession.mockImplementationOnce(() => new Promise(r => { finish = r; }));
  mocks.library.mockImplementationOnce(() => new Promise(() => {}));
  const progress = vi.fn();
  const loading = loadToday(todayScope(), "ja", "comprehension", progress);
  await vi.waitFor(() => expect(progress).toHaveBeenCalledWith(expect.objectContaining({ items: [episodeItem] })));
  expect(progress.mock.calls.at(-1)![0].loadingSources).toContain("Vocabulary");
  finish({ cards: [] });
  await expect(loading).resolves.toMatchObject({ loadingSources: ["Recording details"] });
});
it("does not replay a lost episode grade after another path advances its schedule", async () => {
  const scope = todayScope();
  mocks.watch.mockImplementation(async (path?: string) => {
    if (path) throw Error("lost reply");
    return { items: [episodeItem] };
  });
  await expect(saveTodayGrade(prepareTodayGrade(scope, episode, 3))).rejects.toThrow();
  mocks.watch.mockClear().mockResolvedValue({ items: [{ ...episodeItem, dueAtMs: 1000 }] });
  await expect(retryTodayEpisode(scope)).resolves.toBe("superseded");
  expect(mocks.watch).toHaveBeenCalledTimes(1);
  expect(mocks.watch).toHaveBeenCalledWith();
  expect(pendingTodayEpisode(scope)).toBeNull();
});
it("loads optional Savi details without generating AI or consulting the daemon", async () => {
  mocks.api.postJson.mockResolvedValueOnce({ html: "", source: "savi", enriched: false, media: {} });
  await loadTodayDetails(todayScope(), word, "");
  expect(mocks.api.postJson).toHaveBeenCalledWith("/v2/review/card", expect.objectContaining({
    enrich: false, term: "帰る", lang: "ja",
  }));
});
it("uses the resolved encounter for details when the first context is ambient", async () => {
  mocks.api.postJson.mockResolvedValue({ source: "savi" });
  await loadTodayDetails(todayScope(), { ...word, context: { surface: "帰る", source: "ambient:Browser", atMs: 1 } }, "もう帰る。", "watch:netflix:42:1000");
  expect(mocks.api.postJson).toHaveBeenCalledWith("/v2/review/card", expect.objectContaining({ episodeId: "watch:netflix:42:1000", lineText: "もう帰る。" }));
});

it("generates details only on explicit request using the resolved Savi origin", async () => {
  mocks.api.postJson.mockResolvedValue({ source: "savi", enriched: true });
  await loadTodayDetails(todayScope(), word, "もう帰る。", "watch:resolved:1", true);
  expect(mocks.api.postJson).toHaveBeenCalledWith("/v2/review/card", expect.objectContaining({
    enrich: true, episodeId: "watch:resolved:1", lineText: "もう帰る。", term: "帰る",
  }));
});
it("rejects details that return after the account changes", async () => {
  let resolve!: (value: unknown) => void;
  mocks.api.postJson.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  const pending = loadTodayDetails(todayScope(), word, "もう帰る。", "watch:resolved:1", true);
  mocks.api.token = "dev:b";
  resolve({ source: "savi", enriched: true });
  await expect(pending).rejects.toThrow("account changed");
});
