// @vitest-environment jsdom
import { createElement } from "react";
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
  optIn: vi.fn(),
  putSetting: vi.fn(),
  reviewAudio: vi.fn(),
  library: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/instances", () => ({
  daemonApi: {
    hasBaseUrl: true,
    baseUrl: "http://daemon",
    token: "test",
    fetchRaw: mocks.fetch,
  },
  api: {
    getSettings: async () => ({
      settings: {
        saviRecordedHistoryComplete: { value: true },
        saviBackgroundReview: { value: mocks.optIn() === true },
      },
    }),
    putSetting: mocks.putSetting,
  },
}));
vi.mock("../lib/immersion", () => ({ immersionLibrary: mocks.library }));
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: mocks.request,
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
  mocks.request.mockImplementation(async (path = "", method = "GET", body) => {
    if (method !== "PUT")
      return { items, savePausedHovers: false, knowledgeRevision: 0 };
    const item = items.find((i) => `/${i.id}` === path);
    if (body.rating === "already_known")
      return { ...item, feedback: "already_known", state: "bookmark" };
    if (body.rating === "undo_known") return item;
    return { ...item, dueAtMs: Date.now() + 600000 };
  });
  render(createElement(WatchingReview, { onBack: () => {} }));
}
async function enter() {
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10/,
    }),
  );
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
it("keeps visible and spoken counts singular for one card", async () => {
  setup([first]);
  const row = await screen.findByRole("button", {
    name: "Review Trillion Game, Episode 10, 1 item ready",
  });
  expect(row.textContent).toContain("1 item ready");
  expect(screen.getByText("1 episode · 1 item ready")).toBeTruthy();
});
it(
  "starts with naturally sorted episodes and counts instead of a global " +
    "practice card",
  async () => {
    setup();
    const rows = await screen.findAllByRole("button", {
      name: /Review Trillion Game/,
    });
    expect(rows[0].textContent).toContain("Episode 2");
    expect(rows[1].textContent).toContain("2 items");
    expect(screen.getByText("2 episodes · 3 items ready")).toBeTruthy();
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
    await screen.findByRole("heading", { name: "Episode complete" });
    expect(screen.getAllByText(/2 reviewed/).length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { name: "Other episode" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another episode" }),
    );
    expect(
      screen.getByRole("button", { name: /Review Trillion Game.*Episode 2/ }),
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
      if (++attempts === 1) throw Error("Temporary failure");
      return { ...first, dueAtMs: Date.now() + 600000 };
    });
    await enter();
    await grade();
    await screen.findByRole("alert");
    expect(screen.getByText("Item 1 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
    await screen.findByRole("heading", { name: "Second moment" });
    const writes = mocks.request.mock.calls.filter((c) => c[1] === "PUT");
    expect(writes[0][2].actionId).toBe(writes[1][2].actionId);
    // The heading can render before the passive effect moves keyboard focus.
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("article")),
    );
  },
);
it("keeps candidates out of scheduled practice", async () => {
  setup([{ ...first, state: "candidate" }]);
  const row = await screen.findByRole("button", {
    name: /Review Trillion Game.*0 items ready/,
  });
  expect((row as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("button", { name: "Show answer" })).toBeNull();
  expect(mocks.request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
});
it("skips locally without rating the learner", async () => {
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "Episode complete" });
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
      if (delay === 15000) refresh = cb as () => void;
      return 1;
    }) as typeof window.setInterval);
    setup([first, other]);
    await enter();
    mocks.request.mockResolvedValue({
      items: [other, second],
      savePausedHovers: false,
    });
    await act(async () => refresh?.());
    await screen.findByRole("heading", { name: "Episode complete" });
    expect(screen.queryByRole("heading", { name: "Other episode" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Second moment" })).toBeNull();
  },
);
it(
  "includes zero-item recorded episodes " +
    "and excludes archived review items",
  async () => {
    mocks.library.mockResolvedValue({
      episodes: [
        { id: "empty", title: "Episode 3", show: "Antihero", lang: "ja" },
      ],
      warnings: [],
    });
    setup([{ ...first, dismissed: true }, other]);
    const empty = await screen.findByRole("button", {
      name: /Antihero.*Episode 3/,
    });
    expect((empty as HTMLButtonElement).disabled).toBe(true);
    expect(empty.textContent).toContain("0 items");
    expect(screen.queryByRole("button", { name: /Episode 10/ })).toBeNull();
  },
);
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
    await screen.findByText("No saved episodes yet");
    expect(
      screen.getByText("Review preferences").closest("details")?.open,
    ).toBe(false);
    fireEvent.click(screen.getByText("Review preferences"));
    const choice = screen.getByRole("checkbox", {
      name: /Use Anki and Savi as my complete knowledge baseline/,
    });
    expect((choice as HTMLInputElement).checked).toBe(true);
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

async function selectExtraTarget() {
  mocks.fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      tokens: [{ text: "こんにちは", lemma: "こんにちは" }],
    }),
  });
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Other words I don’t know" }),
  );
  fireEvent.click(
    await screen.findByRole("checkbox", { name: "こんにちは" }),
  );
}

it.each(["one target", "duplicate IDs", "an older refresh"])(
  "keeps the current card and adds a saved target once with %s",
  async (scenario) => {
    setup([first]);
    const added = { ...first, id: "selected", focus: "こんにちは" };
    let resolveRefresh!: (value: {
      items: (typeof first)[];
      savePausedHovers: boolean;
    }) => void;
    mocks.request.mockImplementation(async (path = "", method = "GET") => {
      if (method === "POST")
        return {
          items: scenario === "duplicate IDs" ? [added, added] : [added],
        };
      if (path.endsWith("/screenshot")) return {};
      return { items: [first], savePausedHovers: false };
    });
    await enter();
    await selectExtraTarget();
    if (scenario === "an older refresh") {
      vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
      const refresh = new Promise((resolve) => {
        resolveRefresh = resolve;
      });
      mocks.request.mockImplementationOnce(() => refresh);
      fireEvent.focus(window);
      expect(mocks.request).toHaveBeenLastCalledWith("");
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Save 1 target" }),
    );
    await screen.findByText(/Saved to this episode/);
    if (scenario === "an older refresh") {
      await act(async () =>
        resolveRefresh({ items: [first], savePausedHovers: false }),
      );
    }
    expect(screen.getByText("Item 1 of 2")).toBeTruthy();
    expect(screen.getByText("Hello")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await screen.findByRole("heading", { name: "こんにちは" });
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await screen.findByRole("heading", { name: "Episode complete" });
    expect(screen.getByText("0 reviewed · 2 skipped")).toBeTruthy();
  },
);

it("leaves a re-selected future target on its existing schedule", async () => {
  const future = {
    ...second,
    focus: "こんにちは",
    dueAtMs: Date.now() + 86_400_000,
  };
  setup([first, future]);
  await enter();
  await selectExtraTarget();
  mocks.request.mockResolvedValueOnce({ items: [future, future] });
  fireEvent.click(screen.getByRole("button", { name: "Save 1 target" }));
  await screen.findByText(/only ready targets join the current session/i);
  expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe(
    "0",
  );
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  expect(screen.getByText("Hello")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  const row = screen.getByRole("button", {
    name: "Review Trillion Game, Episode 10, 1 item ready",
  });
  expect(row.textContent).toContain("2 saved");
  expect(row.textContent).toContain(
    "Next review " +
      new Date(future.dueAtMs).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      }),
  );
});

it("only queues due, eligible targets from a mixed receipt", async () => {
  let now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const known = {
    ...second,
    focus: "Known vocabulary",
    state: "bookmark",
    feedback: "already_known",
  };
  setup([first, known]);
  await enter();
  await selectExtraTarget();
  now += 1_000;
  const ready = {
    ...second,
    id: "new",
    focus: "こんにちは",
    dueAtMs: now,
  };
  const future = { ...ready, id: "future", dueAtMs: now + 86_400_000 };
  const blocked = { ...ready, id: "blocked", focus: known.focus };
  mocks.request.mockResolvedValueOnce({
    items: [future, ready, blocked, ready],
  });
  fireEvent.click(screen.getByRole("button", { name: "Save 1 target" }));
  await screen.findByText(/Saved to this episode/);
  expect(screen.getByText("Item 1 of 2")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "こんにちは" });
  expect(screen.getByText("Item 2 of 2")).toBeTruthy();
});

it("keeps a late target save out of a new session", async () => {
  setup([first]);
  const added = { ...first, id: "selected", focus: "こんにちは" };
  let resolveSave!: (value: { items: (typeof first)[] }) => void;
  const save = new Promise((resolve) => {
    resolveSave = resolve;
  });
  mocks.request.mockImplementation(async (path = "", method = "GET") => {
    if (method === "POST") return save;
    if (path.endsWith("/screenshot")) return {};
    return { items: [first], savePausedHovers: false };
  });
  await enter();
  await selectExtraTarget();
  fireEvent.click(
    screen.getByRole("button", { name: "Save 1 target" }),
  );
  expect(mocks.request).toHaveBeenLastCalledWith(
    "/first/targets",
    "POST",
    expect.anything(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await enter();
  await act(async () => resolveSave({ items: [added] }));
  expect(screen.getByRole("heading", { name: "First moment" })).toBeTruthy();
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "Episode complete" });
  expect(screen.getByText("0 reviewed · 1 skipped")).toBeTruthy();
});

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
    expect(
      screen.getByRole("button", { name: /Review Trillion Game.*Episode 10/ })
        .textContent,
    ).toContain("1 item");
    await enter();
    expect(screen.queryByRole("heading", { name: "First moment" })).toBeNull();
  },
);
it("retains bookmarks outside the practice queue", async () => {
  setup([
    { ...first, feedback: "already_known", state: "bookmark" } as typeof first,
    { ...second, state: "bookmark" },
  ]);
  const row = await screen.findByRole("button", {
    name: /Review Trillion Game.*0 items ready/,
  });
  expect((row as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("heading", { name: "Second moment" })).toBeNull();
});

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
it("touch replay restarts current card audio without grading", async () => {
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
  await waitFor(() => expect(audios).toHaveLength(1));
  expect(audios[0].currentTime).toBe(4);
  audios[0].currentTime = 5;
  await screen.findByRole("button", { name: "Replay from start" });
  fireEvent.click(screen.getByRole("button", { name: "Replay from start" }));
  await waitFor(() => expect(audios).toHaveLength(2));
  expect(audios[1].currentTime).toBe(4);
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
    await screen.findByRole("heading", { name: "Episode complete" });
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another episode" }),
    );
    const row = screen.getByRole("button", {
      name: /Review Trillion Game.*Episode 10/,
    });
    expect((row as HTMLButtonElement).disabled).toBe(true);
    expect(row.textContent).toContain("Next review");
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
    await waitFor(() => expect((row as HTMLButtonElement).disabled).toBe(true));
    view.unmount();
    const reloaded = render(
      createElement(WatchingReview, { onBack: () => {} }),
    );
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
it("excludes future scheduled cards and unadmitted candidates", async () => {
  setup([
    { ...first, dueAtMs: Date.now() + 86400000 },
    { ...second, state: "candidate", dueAtMs: 8e15 },
  ]);
  const row = await screen.findByRole("button", {
    name: /Review Trillion Game.*0 items ready/,
  });
  expect((row as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("heading", { name: "First moment" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Second moment" })).toBeNull();
});

it(
  "does not let an older background " + "refresh overwrite a saved rating",
  async () => {
    let refresh: (() => void) | undefined;
    vi.spyOn(window, "setInterval").mockImplementation(((
      cb: TimerHandler,
      delay?: number,
    ) => {
      if (delay === 15000) refresh = cb as () => void;
      return 1;
    }) as typeof window.setInterval);
    setup([first]);
    await enter();
    let resolve!: (v: unknown) => void;
    mocks.request.mockImplementation(async (_path = "", method = "GET") =>
      method === "PUT"
        ? { ...first, dueAtMs: Date.now() + 86400000 }
        : new Promise((r) => {
            resolve = r;
          }),
    );
    act(() => refresh?.());
    await grade();
    await screen.findByRole("heading", { name: "Episode complete" });
    await act(async () => resolve({ items: [first], savePausedHovers: false }));
    fireEvent.click(
      screen.getByRole("button", { name: "Choose another episode" }),
    );
    expect(
      (
        screen.getByRole("button", {
          name: /Review Trillion Game.*Episode 10/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  },
);
it("lets the learner deliberately learn an optional candidate", async () => {
  setup([{ ...first, state: "candidate" }]);
  fireEvent.click(await screen.findByText(/Optional vocabulary/));
  fireEvent.click(screen.getByRole("button", { name: "Learn this" }));
  await waitFor(() =>
    expect(
      mocks.request.mock.calls.some(
        (c) => c[1] === "PUT" && c[2].rating === "learn",
      ),
    ).toBe(true),
  );
});
it("counts known, recalled, and skipped cards separately", async () => {
  const third = {
    ...second,
    id: "third",
    focus: "Third moment",
    lineStartMs: 4000,
  };
  setup([first, second, third]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Second moment" });
  await grade();
  await screen.findByRole("heading", { name: "Third moment" });
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "Episode complete" });
  expect(screen.getByText("1 reviewed · 1 already known · 1 skipped"))
    .toBeTruthy();
});

it("returns only the latest known card to the session", async () => {
  setup([first, second]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Second moment" });
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Episode complete" });
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await screen.findByRole("heading", { name: "Second moment" });
  expect(mocks.request).toHaveBeenLastCalledWith(
    "/second", "PUT", expect.objectContaining({ rating: "undo_known" }),
  );
  await grade();
  await screen.findByRole("heading", { name: "Episode complete" });
  expect(screen.getByText("1 reviewed · 1 already known · 0 skipped"))
    .toBeTruthy();
});

it("keeps a failed correction available to retry", async () => {
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Episode complete" });
  mocks.request.mockRejectedValueOnce(Error("Correction failed"));
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("heading", { name: "Episode complete" }))
    .toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await screen.findByRole("heading", { name: "First moment" });
  const writes = mocks.request.mock.calls.filter(
    (c) => c[1] === "PUT" && c[2].rating === "undo_known",
  );
  expect(writes).toHaveLength(2);
  expect(writes[0][2].actionId).toBe(writes[1][2].actionId);
});

it("leaves a corrected card out of practice when it is not ready", async () => {
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Episode complete" });
  mocks.request.mockResolvedValueOnce({ ...first, state: "candidate" });
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await screen.findByText("0 reviewed · 0 skipped");
  expect(screen.getByRole("heading", { name: "Episode complete" }))
    .toBeTruthy();
});

it("keeps a correction out of a new session for the same episode", async () => {
  setup([first, second]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "I already know this" }));
  await screen.findByRole("heading", { name: "Second moment" });
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Return to learning" }));
  await waitFor(() =>
    expect(screen.queryByRole("button", { name: "Return to learning" }))
      .toBeNull(),
  );
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Second moment" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
  await screen.findByRole("heading", { name: "Episode complete" });
  expect(screen.getByText("0 reviewed · 1 skipped")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Choose another episode" }),
  );
  await enter();
  expect(screen.getByRole("heading", { name: "First moment" })).toBeTruthy();
});

it(
  "does not display an invented review " + "date for an optional candidate",
  async () => {
    setup([{ ...first, state: "candidate", dueAtMs: 1 }]);
    await screen.findByRole("button", {
      name: /Review Trillion Game.*0 items ready/,
    });
    expect(screen.queryByText(/Next review/)).toBeNull();
  },
);

it("hides unsupported correction actions against an older server", async () => {
  mocks.request.mockResolvedValue({
    items: [{ ...first, state: "candidate" }],
    savePausedHovers: false,
  });
  render(createElement(WatchingReview, { onBack: () => {} }));
  await screen.findByRole("button", {
    name: /Review Trillion Game.*0 items ready/,
  });
  expect(screen.queryByText(/Optional vocabulary/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Learn this" })).toBeNull();
});

it.each([false, true])(
  "blocks new enrollment without scheduled runs, opt-in %s",
  async (enabled) => {
    mocks.optIn.mockReturnValue(enabled);
    mocks.request.mockResolvedValue({
      items: [],
      savePausedHovers: false,
      knowledgeRevision: 1,
      backgroundAnalysis: [],
      contentProgress: [],
      workerHealth: "idle",
      workerReady: false,
    });
    mocks.putSetting.mockResolvedValue({ value: false });
    render(createElement(WatchingReview, { onBack: () => {} }));
    await screen.findByText("No saved episodes yet");
    fireEvent.click(screen.getByText("Review preferences"));
    const option = screen.getByRole("checkbox", {
      name: /Prepare vocabulary in the background/,
    }) as HTMLInputElement;
    expect(option.disabled).toBe(!enabled);
    if (enabled) {
      expect(screen.getByRole("alert").textContent).toMatch(/waiting/);
      fireEvent.click(option);
      await waitFor(() => expect(option.checked).toBe(false));
      expect(option.disabled).toBe(true);
    }
    expect(screen.getByText(/has not run recently/)).toBeTruthy();
  },
);

it(
  "discloses AI key use and treats an idle service as normal",
  async () => {
    mocks.request.mockResolvedValue({
      items: [],
      savePausedHovers: false,
      knowledgeRevision: 1,
      backgroundAnalysis: [],
      contentProgress: [],
      workerHealth: "idle",
    });
    mocks.putSetting.mockResolvedValue({ value: true });
    render(createElement(WatchingReview, { onBack: () => {} }));
    await screen.findByText("No saved episodes yet");
    fireEvent.click(screen.getByText("Review preferences"));
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /Prepare vocabulary in the background/,
      }),
    );
    expect(await screen.findByRole("checkbox", {
      name: /Prepare vocabulary in the background/,
      checked: true,
    })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/your own AI keys/i)).toBeTruthy();
  },
);

it(
  "distinguishes a stopped background " + "service from retryable analysis",
  async () => {
    mocks.request.mockResolvedValue({
      items: [],
      savePausedHovers: false,
      knowledgeRevision: 1,
      backgroundAnalysis: [],
      contentProgress: [],
      workerHealth: "stalled",
    });
    mocks.putSetting.mockResolvedValue({ value: true });
    render(createElement(WatchingReview, { onBack: () => {} }));
    await screen.findByText("No saved episodes yet");
    fireEvent.click(screen.getByText("Review preferences"));
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /Prepare vocabulary in the background/,
      }),
    );
    expect(
      await screen.findByText(/waiting for the background service to recover/),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Retry vocabulary analysis" }),
    ).toBeNull();
  },
);

it(
  "explains a daily preparation limit without pretending the episode is " +
    "empty or failed",
  async () => {
    mocks.request.mockResolvedValue({
      items: [first],
      savePausedHovers: true,
      knowledgeRevision: 1,
      backgroundAnalysis: [],
      contentProgress: [
        {
          episodeId: "ep10",
          status: "budget_wait",
          count: 8,
          nextAttemptAtMs: Date.now() + 86400000,
        },
      ],
      workerHealth: "healthy",
    });
    mocks.putSetting.mockResolvedValue({ value: true });
    render(createElement(WatchingReview, { onBack: () => {} }));
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10/,
    });
    fireEvent.click(screen.getByText("Review preferences"));
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /Prepare vocabulary in the background/,
      }),
    );
    expect(
      await screen.findByText(
        /analysis limit reached; resumes after the daily reset/,
      ),
    ).toBeTruthy();
  },
);
