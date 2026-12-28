// @vitest-environment jsdom
import { createElement } from "react";
import { legacyShelfPage } from "../lib/reviewEpisodeShelf";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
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
    enqueue: async () => {},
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
import WatchingReview from "./WatchingReview";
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
it(
  "lets the learner mark an item already known before revealing or opening " +
    "more options",
  async () => {
    setup();
    await enter();
    const known = screen.getByRole("button", { name: "I already know this" });
    expect(known.closest("details")).toBeNull();
    expect(screen.queryByText("Hello")).toBeNull();
    fireEvent.click(known);
    await screen.findByRole("heading", { name: "Second moment" });
    const writes = mocks.request.mock.calls.filter((c) => c[1] === "PUT");
    expect(writes).toHaveLength(1);
    expect(writes[0][0]).toBe("/first");
    expect(writes[0][2].rating).toBe("already_known");
  },
);
it("returns a known target to the current episode set", async () => {
  setup([first, second]);
  mocks.request.mockImplementation(async (_path, method, body) => {
    if (method !== "PUT") return { items: [first, second] };
    return body.rating === "already_known"
      ? { ...first, state: "bookmark", feedback: "already_known" }
      : first;
  });
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Second moment" });
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await screen.findByRole("heading", { name: "First moment" });
  const writes = mocks.request.mock.calls.filter((call) => call[1] === "PUT");
  expect(writes.map(([_path, _method, body]) => body.rating)).toEqual([
    "already_known",
    "undo_known",
  ]);
  expect(writes.map(([path]) => path)).toEqual(["/first", "/first"]);
});

it(
  "starts with naturally sorted episodes and counts instead of a global " +
    "practice card",
  async () => {
    setup();
    expect(
      screen.queryByRole("button", { name: /^Review Trillion Game/ }),
    ).toBeNull();
    await openShow();
    const list = await screen.findByRole("list", { name: "Trillion Game" });
    await waitFor(() => {
      const rows = Array.from(list.querySelectorAll("li > button"));
      expect(
        rows.map((row) => row.querySelector("strong")?.textContent),
      ).toEqual(["Episode 2", "Episode 10"]);
      expect(rows[1].textContent).toContain("2 items");
    });
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.queryByText("Today’s practice")).toBeNull();
    expect(screen.queryByText("Saved from watching")).toBeNull();
  },
);
it(
  "reviews each ready episode item once without crossing into another " +
    "episode",
  async () => {
    setup();
    await enter();
    expect(screen.getByText("Item 1 of 2")).toBeTruthy();
    await grade();
    await screen.findByRole("heading", { name: "Second moment" });
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
    await grade();
    await screen.findByRole("heading", { name: "Session complete" });
    expect(screen.getAllByText(/2 words reviewed/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Other episode" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    expect(
      await screen.findByRole("button", {
        name: /Review Trillion Game.*Episode 2/,
      }),
    ).toBeTruthy();
  },
);
it(
  "does not advance on failure and " + "reuses the grade action ID on retry",
  async () => {
    setup();
    let attempts = 0;
    mocks.request.mockImplementation(async (_p = "", method = "GET") => {
      if (method !== "PUT")
        return { items: [first, second], savePausedHovers: false };
      if (++attempts === 1)
        throw Object.assign(Error("Rejected"), { status: 409 });
      return { ...first, dueAtMs: Date.now() + 600000 };
    });
    await enter();
    await grade();
    await screen.findByRole("heading", { name: "Second moment" });
    await grade();
    await screen.findByRole("alert");
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
    await screen.findByRole("heading", { name: "Second moment" });
    const writes = mocks.request.mock.calls.filter((c) => c[1] === "PUT");
    expect(writes[0][2].actionId).toBe(writes[1][2].actionId);
    expect(writes).toHaveLength(2);
  },
);
it("rates a candidate directly without an admission step", async () => {
  const candidate = { ...first, state: "candidate" };
  setup([candidate]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  expect(
    screen.queryByRole("button", { name: "Add this moment to review" }),
  ).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
  await screen.findByRole("heading", { name: "Session complete" });
  expect(mocks.request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await screen.findByRole("button", { name: "Back to shows" });
  expect(mocks.request.mock.calls.find((c) => c[1] === "PUT")?.[2].rating).toBe(
    "episode_good",
  );
});
it("skips locally without rating the learner", async () => {
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "Session complete" });
  expect(screen.getAllByText(/1 skipped/).length).toBeGreaterThan(0);
  expect(mocks.request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
});
it(
  "keeps the session finite during " + "background additions and removals",
  async () => {
    let refresh: (() => void) | undefined;
    vi.spyOn(window, "setInterval").mockImplementation(((
      cb: TimerHandler,
      delay?: number,
    ) => {
      if (delay === 60_000) refresh = cb as () => void;
      return 1;
    }) as typeof window.setInterval);
    setup([first, other]);
    await enter();
    mocks.request.mockResolvedValue({
      items: [other, second],
      savePausedHovers: false,
    });
    await act(async () => refresh?.());
    await screen.findByRole("heading", { name: "Session complete" });
    expect(screen.queryByRole("heading", { name: "Other episode" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Second moment" })).toBeNull();
  },
);
it("searches saved episodes separately from recordings", async () => {
  setup([{ ...first, dismissed: true }, other]);
  await openShow();
  expect(screen.queryByRole("button", { name: "All saved" })).toBeNull();
  expect(
    screen.getByRole("searchbox", { name: "Find an episode" }),
  ).toBeTruthy();
  expect(mocks.library).not.toHaveBeenCalled();
  const search = screen.getByRole("searchbox");
  fireEvent.change(search, { target: { value: "ＴＲＩＬＬＩＯＮ" } });
  expect(
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 2/,
    }),
  ).toBeTruthy();
  fireEvent.change(search, { target: { value: "missing" } });
  expect(await screen.findByText("No matching episodes.")).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: /Review Trillion Game/ }),
  ).toBeNull();
});
it("cancels pending playback when leaving the episode", async () => {
  let resolve!: (v: unknown) => void;
  const revoke = vi.fn();
  mocks.reviewAudio.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: /Play episode audio/ }));
  expect(
    (
      screen.getByRole("button", {
        name: "Loading audio…",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await act(async () =>
    resolve({ url: "audio", startMs: 0, endMs: 1000, revoke }),
  );
  expect(revoke).toHaveBeenCalled();
});
it(
  "keeps preferences collapsed and preserves the selected knowledge " +
    "baseline",
  async () => {
    setup([]);
    mocks.putSetting.mockResolvedValue({ value: false });
    await screen.findByText("No saved episodes yet.");
    expect(
      screen.getByText("Review preferences").closest("details")?.open,
    ).toBe(false);
    fireEvent.click(screen.getByText("Review preferences"));
    const choice = screen.getByRole("checkbox", {
      name: /Use Anki and Soak as my complete knowledge baseline/,
    });
    await waitFor(() =>
      expect((choice as HTMLInputElement).checked).toBe(true),
    );
    fireEvent.click(choice);
    await waitFor(() =>
      expect(mocks.putSetting).toHaveBeenCalledWith(
        "saviRecordedHistoryComplete",
        false,
        expect.any(Number),
      ),
    );
  },
);

it(
  "adds selected unknown words to this episode session without losing the " +
    "current card",
  async () => {
    setup([first]);
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        tokens: [{ text: "こんにちは", lemma: "こんにちは" }],
      }),
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const added = {
      ...first,
      id: "selected",
      focus: "こんにちは",
      dueAtMs: Date.now() + 1200,
    };
    mocks.request.mockImplementation(async (path = "", method = "GET") =>
      method === "POST"
        ? { items: [added] }
        : path.endsWith("/screenshot")
          ? {}
          : { items: [first], savePausedHovers: false },
    );
    await enter();
    clock.mockReturnValue(added.dueAtMs + 100);
    fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Other words I don’t know" }),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "こんにちは" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Add 1 to this session" }),
    );
    await screen.findByText("Item 1 of 2");
    expect(screen.getByText("Hello")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await screen.findByRole("heading", { name: "こんにちは" });
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
  },
);

it(
  "removes known focuses from episode reviews, including duplicates, after " +
    "reopening",
  async () => {
    const duplicate = { ...second, focus: first.focus };
    const rows = [first, duplicate, { ...second, id: "third" }];
    setup(rows);
    mocks.request.mockImplementation(async (_path = "", method = "GET") => {
      if (method === "PUT") {
        rows[0] = {
          ...first,
          feedback: "already_known",
          state: "bookmark",
        } as typeof first;
        return rows[0];
      }
      return { items: rows, savePausedHovers: false };
    });
    await enter();
    fireEvent.click(
      screen.getByRole("button", { name: "I already know this" }),
    );
    await screen.findByRole("heading", { name: "Second moment" });
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10, 1 item ready/,
    });
    await enter();
    expect(screen.queryByRole("heading", { name: "First moment" })).toBeNull();
  },
);
it(
  "excludes previously known targets on initial load but retains ordinary " +
    "bookmarks",
  async () => {
    setup([
      {
        ...first,
        feedback: "already_known",
        state: "bookmark",
      } as typeof first,
      { ...second, state: "bookmark" },
    ]);
    await enter();
    expect(screen.getByRole("heading", { name: "Second moment" })).toBeTruthy();
    expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  },
);

it(
  "S replays current card audio from " + "its start even while playing",
  async () => {
    const audios: Array<{ currentTime: number; pause: () => void }> = [];
    class FakeAudio extends EventTarget {
      currentTime = 0;
      constructor() {
        super();
        audios.push(this);
      }
      load() {
        this.dispatchEvent(new Event("loadedmetadata"));
      }
      play() {
        this.dispatchEvent(new Event("playing"));
        return Promise.resolve();
      }
      pause() {
        this.dispatchEvent(new Event("pause"));
      }
    }
    vi.stubGlobal("Audio", FakeAudio);
    mocks.reviewAudio.mockResolvedValue({
      url: "clip",
      startMs: 4000,
      endMs: 6000,
    });
    setup([first]);
    await enter();
    fireEvent.keyDown(window, { key: "s" });
    expect(mocks.reviewAudio).toHaveBeenCalledOnce();
    await waitFor(() => expect(audios).toHaveLength(1));
    expect(audios[0].currentTime).toBe(4);
    audios[0].currentTime = 5;
    // S is ignored while audio is loading. The Audio exists before React
    // commits "playing", so pressing S on that alone can lose the press.
    await screen.findByRole("button", { name: "Pause audio" });
    fireEvent.keyDown(window, { key: "s" });
    await waitFor(() => expect(audios).toHaveLength(2));
    expect(audios[1].currentTime).toBe(4);
    expect(screen.getByText("Item 1 of 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
  },
);
it("keeps the source time through play, pause, resume and end", async () => {
  const audios: Array<{ currentTime: number; pause: () => void }> = [];
  class FakeAudio extends EventTarget {
    currentTime = 0;
    constructor() {
      super();
      audios.push(this);
    }
    load() {
      this.dispatchEvent(new Event("loadedmetadata"));
    }
    play() {
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    }
    pause() {
      this.dispatchEvent(new Event("pause"));
    }
  }
  vi.stubGlobal("Audio", FakeAudio);
  mocks.reviewAudio.mockResolvedValue({
    url: "clip",
    startMs: 4000,
    endMs: 6000,
  });
  setup([{ ...first, lineStartMs: 247000, lineEndMs: 249000 }]);
  await enter();
  const stamp = screen.getByText("Episode line at 4:07");
  fireEvent.click(screen.getByRole("button", { name: /Play episode audio/ }));
  expect(stamp.isConnected).toBe(true);
  await waitFor(() => expect(audios).toHaveLength(1));
  expect(audios[0].currentTime).toBe(4);
  audios[0].currentTime = 5;
  fireEvent.click(await screen.findByRole("button", { name: "Pause audio" }));
  fireEvent.click(await screen.findByRole("button", { name: /Resume audio/ }));
  await screen.findByRole("button", { name: "Pause audio" });
  expect(stamp.isConnected).toBe(true);
  expect(audios).toHaveLength(1);
  expect(audios[0].currentTime).toBe(5);
  await act(async () => {
    audios[0].currentTime = 6;
    (audios[0] as unknown as EventTarget).dispatchEvent(
      new Event("timeupdate"),
    );
  });
  await screen.findByRole("button", { name: /Play episode audio/ });
  expect(stamp.isConnected).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Replay from start" }),
  ).toBeNull();
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
});
it(
  "ignores S in editors, during composition, " +
    "repeats and modified shortcuts",
  async () => {
    setup([first]);
    await enter();
    for (const tag of ["input", "textarea", "select", "div"]) {
      const editor = document.createElement(tag);
      if (tag === "div") editor.setAttribute("contenteditable", "true");
      document.body.append(editor);
      fireEvent.keyDown(editor, { key: "s" });
      editor.remove();
    }
    for (const options of [
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { repeat: true },
      { isComposing: true },
    ])
      fireEvent.keyDown(window, { key: "s", ...options });
    expect(mocks.reviewAudio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    fireEvent.keyDown(window, { key: "s" });
    expect(mocks.reviewAudio).not.toHaveBeenCalled();
  },
);

it(
  "keeps a remembered card out after leaving, syncing and remounting until " +
    "it is due",
  async () => {
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    let rows = [first];
    mocks.request.mockImplementation(async (_path = "", method = "GET") => {
      if (method === "PUT") {
        rows = [{ ...first, dueAtMs: now + 86400000 }];
        return rows[0];
      }
      return { items: rows, savePausedHovers: false };
    });
    const view = render(createElement(WatchingReview, { onBack: () => {} }));
    await enter();
    await grade();
    await screen.findByRole("heading", { name: "Session complete" });
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    const row = await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10, 0 items ready/,
    });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.textContent).toContain("Next review");
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect((row as HTMLButtonElement).disabled).toBe(true));
    view.unmount();
    const reloaded = render(
      createElement(WatchingReview, { onBack: () => {} }),
    );
    await openShow();
    await waitFor(() =>
      expect(
        (
          screen.getByRole("button", {
            name: /Review Trillion Game.*Episode 10/,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    reloaded.unmount();
    now += 86400000;
    render(createElement(WatchingReview, { onBack: () => {} }));
    await enter();
    expect(screen.getByRole("heading", { name: "First moment" })).toBeTruthy();
  },
);
it("excludes future scheduled cards but includes new candidates", async () => {
  setup([
    { ...first, dueAtMs: Date.now() + 86400000 },
    { ...second, state: "candidate", dueAtMs: 8e15 },
  ]);
  await enter();
  expect(screen.queryByRole("heading", { name: "First moment" })).toBeNull();
  expect(screen.getByRole("heading", { name: "Second moment" })).toBeTruthy();
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
});

it(
  "does not let an older background " + "refresh overwrite a saved rating",
  async () => {
    let refresh: (() => void) | undefined;
    vi.spyOn(window, "setInterval").mockImplementation(((
      cb: TimerHandler,
      delay?: number,
    ) => {
      if (delay === 60_000) refresh = cb as () => void;
      return 1;
    }) as typeof window.setInterval);
    setup([first]);
    await enter();
    let resolve!: (v: unknown) => void;
    const graded = { ...first, dueAtMs: Date.now() + 86400000 };
    mocks.request.mockImplementation(async (path = "", method = "GET") => {
      if (method === "PUT") return graded;
      if (new URL(path, "http://localhost").searchParams.has("ids"))
        return new Promise((r) => {
          resolve = r;
        });
      return { items: [graded], savePausedHovers: false };
    });
    act(() => {
      void refresh?.();
    });
    await grade();
    await screen.findByRole("heading", { name: "Session complete" });
    await act(async () => resolve({ items: [first], savePausedHovers: false }));
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    const gradedRow = await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10, 0 items ready/,
    });
    expect((gradedRow as HTMLButtonElement).disabled).toBe(true);
  },
);

it("keeps untimed bookmarks usable without playback", async () => {
  setup([{ ...first, lineStartMs: 0, lineEndMs: 0 }]);
  await enter();
  expect(
    screen.queryByRole("button", { name: /Play episode audio/ }),
  ).toBeNull();
  expect(screen.queryByText(/^Episode line at/)).toBeNull();
  expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
  fireEvent.keyDown(window, { key: "s" });
  expect(mocks.reviewAudio).not.toHaveBeenCalled();
});

it("shows progress on the known button and sends a single write", async () => {
  setup();
  await enter();
  let done!: (row: unknown) => void;
  mocks.request.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        done = resolve;
      }),
  );
  const button = screen.getByRole("button", { name: "I already know this" });
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.getAttribute("aria-busy")).toBe("true");
  expect(button.textContent).toMatch(/Marking/);
  expect(mocks.request.mock.calls.filter((c) => c[1] === "PUT")).toHaveLength(
    1,
  );
  await act(async () =>
    done({ ...first, feedback: "already_known", state: "bookmark" }),
  );
  await screen.findByRole("heading", { name: "Second moment" });
});
