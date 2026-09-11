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

const mocks = vi.hoisted(() => ({ request: vi.fn(), putSetting: vi.fn() }));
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
