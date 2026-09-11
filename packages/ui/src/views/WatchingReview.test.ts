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
import { afterEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ request: vi.fn(), putSetting: vi.fn(), reviewAudio: vi.fn() }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/instances", () => ({
  api: {
    getSettings: async () => ({
      settings: { saviRecordedHistoryComplete: { value: true } },
    }),
    putSetting: mocks.putSetting,
  },
}));
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: mocks.request,
  reviewAudio: mocks.reviewAudio,
}));
import WatchingReview from "./WatchingReview";

const common = {
  lang: "ja",
  episodeId: "episode",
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
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shows audio loading and playing states and allows pausing without grading", async () => {
  class TestAudio extends EventTarget {
    currentTime = 0;
    load() { this.dispatchEvent(new Event("loadedmetadata")); }
    play() { this.dispatchEvent(new Event("playing")); return Promise.resolve(); }
    pause() { this.dispatchEvent(new Event("pause")); }
  }
  vi.stubGlobal("Audio", TestAudio);
  let resolveAudio!: (value: { url: string; startMs: number; endMs: number }) => void;
  mocks.reviewAudio.mockImplementation(() => new Promise((resolve) => { resolveAudio = resolve; }));
  mocks.request.mockResolvedValue({
    items: [{ ...common, id: "audio", focus: "Audio moment", state: "scheduled" }],
    savePausedHovers: false,
  });
  render(createElement(WatchingReview, { onBack: () => {} }));
  await screen.findByRole("heading", { name: "Audio moment" });
  fireEvent.click(screen.getByRole("button", { name: /Play episode audio/ }));
  expect((screen.getByRole("button", { name: "Loading audio…" }) as HTMLButtonElement).disabled).toBe(true);
  await act(async () => resolveAudio({ url: "test-audio", startMs: 0, endMs: 1000 }));
  fireEvent.click(screen.getByRole("button", { name: "Pause audio" }));
  expect(screen.getByRole("button", { name: /Play episode audio/ })).toBeTruthy();
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

it("keeps the answer at timer expiry, then summarizes successful grades and allows untimed practice", async () => {
  let tick: (() => void) | undefined;
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  vi.spyOn(window, "setInterval").mockImplementation(((callback: TimerHandler, delay?: number) => {
    if (delay === 1000) tick = callback as () => void;
    return 1;
  }) as typeof window.setInterval);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  const first = { ...common, id: "first", focus: "First moment", state: "scheduled" };
  const second = { ...common, id: "second", focus: "Second moment", state: "scheduled" };
  mocks.request.mockImplementation(async (_path = "", method = "GET") =>
    method === "PUT"
      ? { ...first, dueAtMs: now + 800000 }
      : { items: [first, second], savePausedHovers: false },
  );
  render(createElement(WatchingReview, { onBack: () => {} }));
  await screen.findByRole("heading", { name: "First moment" });
  fireEvent.click(screen.getByRole("button", { name: "Start 3-minute session" }));
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  clock.mockReturnValue(now + 180000);
  act(() => tick?.());
  expect(screen.getByText(/Three minutes are up/)).toBeTruthy();
  expect(screen.getByText("Hello")).toBeTruthy();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: /Review again soon/ }));
  await screen.findByRole("heading", { name: "Session complete" });
  expect(screen.getByText(/You reviewed 1 moment, with 1 to revisit soon/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Continue without a timer" }));
  expect(screen.getByRole("heading", { name: "Second moment" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
});

it("counts only saved grades and resets the next card's options and focus", async () => {
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  const first = { ...common, id: "first", focus: "First moment", state: "scheduled" };
  const second = { ...common, id: "second", focus: "Second moment", state: "scheduled" };
  let attempts = 0;
  mocks.request.mockImplementation(async (_path = "", method = "GET") => {
    if (method !== "PUT") return { items: [first, second], savePausedHovers: false };
    if (++attempts === 1) throw new Error("Temporary network failure");
    return { ...first, dueAtMs: Date.now() + 600000 };
  });
  render(createElement(WatchingReview, { onBack: () => {} }));
  await screen.findByRole("heading", { name: "First moment" });
  fireEvent.click(screen.getByRole("button", { name: "Start 3-minute session" }));
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  fireEvent.click(screen.getByText("More options"));
  fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
  await screen.findByRole("alert");
  expect(screen.getByText("0 reviewed")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /I remembered it/ }));
  await screen.findByRole("heading", { name: "Second moment" });
  expect(screen.getByText("1 reviewed")).toBeTruthy();
  expect(screen.getByText("More options").closest("details")?.open).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("article"));
  expect(scroll).toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Finish session" }));
  expect(screen.getByText(/You reviewed 1 moment\. 1 still ready/)).toBeTruthy();
});

it("keeps preferences out of the practice flow until the learner opens them", async () => {
  mocks.request.mockResolvedValue({
    items: [],
    savePausedHovers: true,
    aiDecisions: [],
  });
  mocks.putSetting.mockResolvedValue({ value: false });
  render(createElement(WatchingReview, { onBack: () => {} }));

  await screen.findByRole("heading", { name: "You’re caught up" });
  expect(
    screen.getByText("Review preferences").closest("details")?.open,
  ).toBe(false);

  fireEvent.click(screen.getByText("Review preferences"));
  const choice = screen.getByRole("checkbox", {
    name: /Use Anki and Savi as my complete knowledge baseline/,
  });
  expect((choice as HTMLInputElement).checked).toBe(true);
  fireEvent.click(choice);
  expect(mocks.putSetting).toHaveBeenCalledWith(
    "saviRecordedHistoryComplete",
    false,
    expect.any(Number),
  );
});

it("groups saved moments by show and episode and keeps a selected item after admission", async () => {
  const scroll = vi.fn();
  HTMLElement.prototype.scrollIntoView = scroll;
  const candidate = {
    ...common,
    id: "candidate",
    focus: "Test candidate",
    state: "candidate",
  };
  mocks.request.mockImplementation(async (_path = "", method = "GET") =>
    method === "PUT"
      ? { ...candidate, state: "scheduled" }
      : {
          items: [
            { ...common, id: "due", focus: "Due item", state: "scheduled" },
            candidate,
          ],
          savePausedHovers: false,
        },
  );
  render(createElement(WatchingReview, { onBack: () => {} }));

  await screen.findByRole("heading", { name: "Due item" });
  fireEvent.click(screen.getByRole("button", { name: /Saved from watching/ }));
  expect(screen.getByRole("heading", { name: "Trillion Game" })).toBeTruthy();
  fireEvent.click(screen.getByText("Episode 10", { selector: "summary span" }));
  fireEvent.click(screen.getByRole("button", { name: /Test candidate/ }));
  expect(screen.getByRole("heading", { name: "Test candidate" })).toBeTruthy();
  expect(scroll).toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Add this moment to review" }),
  );
  await waitFor(() =>
    expect(screen.getByRole("heading", { name: "Test candidate" })).toBeTruthy(),
  );
});

it("shows newly synced moments in the grouped collection", async () => {
  let refresh: (() => void) | undefined;
  vi.spyOn(window, "setInterval").mockImplementation(
    ((callback: TimerHandler, delay?: number) => {
      if (delay === 15_000) refresh = callback as () => void;
      return 1;
    }) as typeof window.setInterval,
  );
  mocks.request
    .mockResolvedValueOnce({
      items: [],
      savePausedHovers: true,
      aiDecisions: [],
    })
    .mockResolvedValueOnce({
      items: [
        {
          ...common,
          id: "new",
          focus: "New from Netflix",
          state: "candidate",
        },
      ],
      savePausedHovers: true,
      aiDecisions: [],
    });
  render(createElement(WatchingReview, { onBack: () => {} }));

  await screen.findByRole("heading", { name: "You’re caught up" });
  await act(async () => refresh?.());
  await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: /Saved from watching/ }));
  fireEvent.click(screen.getByText("Episode 10", { selector: "summary span" }));
  expect(screen.getByRole("button", { name: /New from Netflix/ })).toBeTruthy();
});

it("falls back to the due queue if a selected item disappears during sync", async () => {
  let refresh: (() => void) | undefined;
  vi.spyOn(window, "setInterval").mockImplementation(
    ((callback: TimerHandler, delay?: number) => {
      if (delay === 15_000) refresh = callback as () => void;
      return 1;
    }) as typeof window.setInterval,
  );
  const selected = {
    ...common,
    id: "selected",
    focus: "Temporary item",
    state: "candidate",
  };
  const due = { ...common, id: "due", focus: "Still due", state: "scheduled" };
  mocks.request
    .mockResolvedValueOnce({ items: [due, selected], savePausedHovers: true })
    .mockResolvedValueOnce({ items: [due], savePausedHovers: true });
  render(createElement(WatchingReview, { onBack: () => {} }));

  await screen.findByRole("heading", { name: "Still due" });
  fireEvent.click(screen.getByRole("button", { name: /Saved from watching/ }));
  fireEvent.click(screen.getByText("Episode 10", { selector: "summary span" }));
  fireEvent.click(screen.getByRole("button", { name: /Temporary item/ }));
  await screen.findByRole("heading", { name: "Temporary item" });

  await act(async () => refresh?.());
  await screen.findByRole("heading", { name: "Still due" });
});
