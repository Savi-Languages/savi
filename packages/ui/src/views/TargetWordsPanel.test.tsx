// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import TargetWordsPanel from "./TargetWordsPanel";

const mock = vi.hoisted(() => ({
  enqueue: vi.fn(async () => {}),
  getTargets: vi.fn(),
  token: "dev:first",
}));
vi.mock("../lib/instances", () => ({
  api: {
    get token() {
      return mock.token;
    },
    getSettings: async () => ({ settings: {} }),
    getJson: mock.getTargets,
  },
  queue: {
    enqueue: mock.enqueue,
    pendingTargetDismissals: async () => new Set(),
  },
  drainSoon: () => {},
}));
vi.mock("../lib/mediaIdentity", async (load) => ({
  ...(await load<typeof import("../lib/mediaIdentity")>()),
  readIdentity: async () => ({
    mediaType: "tv",
    tmdbId: 1,
    season: 1,
    episode: 1,
    title: "Season one",
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  mock.token = "dev:first";
});

beforeEach(() => {
  let version = 0;
  mock.getTargets.mockImplementation(async () => ({
    deckVersion: String(++version),
    profileHash: "same-profile",
    source: "rules",
    targets: [
      { lemma: "casa", reason: "Frequent", count: 2, exampleCue: "La casa" },
    ],
  }));
});
const panel = (playing: boolean, source = "capture:test") => (
  <TargetWordsPanel
    source={source}
    lang="es"
    title="Episode"
    playing={playing}
  />
);

it("keeps an accepted word across refresh and playback for the same account", async () => {
  const view = render(panel(false));
  fireEvent.click(
    await screen.findByRole("button", { name: "Listen for this" }),
  );
  await screen.findByRole("button", { name: "Listening for this" });
  const refresh = () =>
    fireEvent.click(screen.getByRole("button", { name: "Refresh words" }));
  refresh();
  await waitFor(() => expect(mock.getTargets).toHaveBeenCalledTimes(2));
  await screen.findByRole("button", { name: "Refresh words" });
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "Listening for this",
    }).disabled,
  ).toBe(true);
  view.rerender(panel(true));
  expect(mock.enqueue).toHaveBeenCalledTimes(1);
  expect(
    screen.getByText(/1 word · Ranked by expected comprehension/),
  ).toBeTruthy();

  view.rerender(panel(false));
  mock.token = "dev:second";
  refresh();
  await screen.findByRole("button", { name: "Listen for this" });
});

it("records playback acceptance once and resets it for another source", async () => {
  const view = render(panel(false));
  await screen.findByRole("button", { name: "Listen for this" });
  view.rerender(panel(true));
  await screen.findByRole("button", { name: "Listening for this" });
  expect(mock.enqueue).toHaveBeenCalledTimes(1);
  view.rerender(panel(false));
  fireEvent.click(screen.getByRole("button", { name: "Refresh words" }));
  await waitFor(() => expect(mock.getTargets).toHaveBeenCalledTimes(2));
  await screen.findByRole("button", { name: "Refresh words" });
  view.rerender(panel(true));
  expect(mock.enqueue).toHaveBeenCalledTimes(1);
  view.rerender(panel(false, "capture:next"));
  await screen.findByRole("button", { name: "Listen for this" });
});
