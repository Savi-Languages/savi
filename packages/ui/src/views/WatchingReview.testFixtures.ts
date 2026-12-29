import { createElement } from "react";
import { legacyShelfPage } from "../lib/reviewEpisodeShelf";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import WatchingReview from "./WatchingReview";

const mocks = vi.hoisted(() => ({
  enqueue: vi.fn(async () => {}),
  request: vi.fn(),
  putSetting: vi.fn(),
  reviewAudio: vi.fn(),
  library: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/instances", () => ({
  drainSoon: vi.fn(),
  queue: {
    currentOwner: () => "test",
    currentScope: () => '["http://local","test"]',
    pendingEpisodeGrades: async () => new Set(),
    enqueue: mocks.enqueue,
  },
  daemonApi: {
    hasBaseUrl: true,
    baseUrl: "http://daemon",
    token: "test",
    fetchRaw: mocks.fetch,
    getEpisodes: async () => ({ episodes: [], warnings: [] }),
  },
  api: {
    baseUrl: "http://local",
    token: "dev:test",
    showPoster: async () => ({ posterUrl: null, backdropUrl: null }),
    getSettings: async () => ({
      settings: { saviRecordedHistoryComplete: { value: true } },
    }),
    translate: async () => ({ text: "Sentence example" }),
    putSetting: mocks.putSetting,
  },
}));
vi.mock("../lib/immersion", () => ({ immersionLibrary: mocks.library }));
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: async (
    path = "",
    method = "GET",
    body?: unknown,
    signal?: AbortSignal,
  ) => {
    const result = await mocks.request(path, method, body, signal);
    if (!path.startsWith("/episodes?") || !Array.isArray(result.items))
      return result;
    const q = new URL(path, "http://localhost").searchParams;
    return legacyShelfPage(
      [...result.items],
      {
        lang: q.get("lang")!,
        all: q.get("all") === "true",
        shows: q.get("shows") === "true",
        q: q.get("q") ?? "",
        show: q.get("show") ?? undefined,
        episode: q.get("episode") ?? undefined,
        after: q.get("after") ?? undefined,
        ids: JSON.parse(q.get("ids") ?? "null") ?? undefined,
        limit: Number(q.get("limit")),
      },
      Date.now(),
    );
  },
  reviewAudio: mocks.reviewAudio,
}));
vi.mock("../lib/reviewCard", async (original) => ({
  ...(await original<typeof import("../lib/reviewCard")>()),
  loadReviewCard: async () => ({
    html: "",
    source: "savi",
    enriched: false,
    media: {},
  }),
}));
vi.mock("./EpisodeDiscoveryPanel", () => ({ default: () => null }));
const first = {
  id: "first",
  focus: "First moment",
  lang: "ja",
  episodeId: "ep10",
  show: "Trillion Game",
  episodeTitle: "Episode 10",
  lineStartMs: 0,
  lineEndMs: 1000,
  lineText: "こんにちは",
  meaning: "Hello",
  reason: "Practice",
  kind: "learn",
  createdAtMs: 1,
  dueAtMs: 1,
  dismissed: false,
  state: "scheduled",
};
const second = {
  ...first,
  id: "second",
  focus: "Second moment",
  lineStartMs: 2000,
  dueAtMs: 1,
};
const other = {
  ...first,
  id: "other",
  episodeId: "ep2",
  episodeTitle: "Episode 2",
  focus: "Other episode",
};
beforeEach(() => {
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  mocks.library.mockResolvedValue({ episodes: [], warnings: [] });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function setup(items = [first, second, other]) {
  mocks.request.mockImplementation(async (path = "", method = "GET") =>
    method === "PUT"
      ? {
          ...items.find((i) => `/${i.id}` === path),
          dueAtMs: Date.now() + 600000,
        }
      : { items, savePausedHovers: false },
  );
  render(createElement(WatchingReview, { onBack: () => {} }));
}
async function openShow() {
  if (!screen.queryByRole("button", { name: "Back to shows" })) {
    fireEvent.click(
      await screen.findByRole("button", { name: "Trillion Game" }),
    );
  }
}
async function enter() {
  await openShow();
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10/,
    }),
  );
  await screen.findByRole("article");
}
async function grade() {
  const reveal = await screen.findByRole("button", { name: "Show answer" });
  await waitFor(() =>
    expect((reveal as HTMLButtonElement).disabled).toBe(false),
  );
  fireEvent.click(reveal);
  fireEvent.click(
    await screen.findByRole("button", { name: /I remembered it/ }),
  );
}

export { setup, enter, mocks, first, second, openShow, grade, other };
