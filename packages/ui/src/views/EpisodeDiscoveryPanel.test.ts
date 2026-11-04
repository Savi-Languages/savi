// @vitest-environment jsdom
import { createElement } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  status: vi.fn(),
  scan: vi.fn(),
  put: vi.fn(),
}));
vi.mock("../lib/episodeDiscovery", () => ({
  discoveryStatus: mocks.status,
  discoverEpisode: mocks.scan,
}));
vi.mock("../lib/instances", () => ({ api: { putSetting: mocks.put } }));
import EpisodeDiscoveryPanel from "./EpisodeDiscoveryPanel";
const episode = {
  id: "ep1",
  title: "Episode 1",
  show: "Antihero",
  lang: "ja",
  source: "daemon" as const,
  createdAtMs: 1,
  lineCount: 1,
  durationMs: 1000,
  takeCount: 1,
};
const allowance = {
  enabled: true,
  used: 0,
  limit: 10,
  remaining: 10,
  resetsAtMs: 1,
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it(
  "shows a pending indicator then ranked results without rerunning on " +
    "rerenders",
  async () => {
    let finish!: (r: unknown) => void;
    mocks.status.mockResolvedValue(allowance);
    mocks.scan.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const onAdded = vi.fn();
    const view = render(
      createElement(EpisodeDiscoveryPanel, {
        episodes: [episode],
        items: [],
        onAdded,
      }),
    );
    await screen.findByText(/AI is comparing/);
    finish({
      status: "complete",
      added: 1,
      summary: "One useful word.",
      picks: [
        {
          id: "one",
          rank: 1,
          focus: "準備",
          reason: "Useful for planning.",
          frequency: [],
        },
      ],
    });
    await screen.findByText("1 extra item saved");
    expect(onAdded).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByText("See ranked picks and frequency evidence"),
    );
    expect(screen.getByText("1. 準備")).toBeTruthy();
    view.rerender(
      createElement(EpisodeDiscoveryPanel, {
        episodes: [episode],
        items: [],
        onAdded,
      }),
    );
    expect(mocks.scan).toHaveBeenCalledOnce();
  },
);
it(
  "does not analyze before opting in; a " +
    "failure shows retry without looping",
  async () => {
    mocks.status.mockResolvedValue({ ...allowance, enabled: false });
    mocks.put.mockImplementation(async () => {
      mocks.status.mockResolvedValue(allowance);
    });
    mocks.scan.mockRejectedValue(Error("Full subtitles unavailable"));
    render(
      createElement(EpisodeDiscoveryPanel, {
        episodes: [episode],
        items: [],
        onAdded: () => {},
      }),
    );
    const toggle = await screen.findByRole("checkbox");
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    expect(mocks.scan).not.toHaveBeenCalled();
    fireEvent.click(toggle);
    await screen.findByRole("alert");
    expect(
      screen.getByRole("button", { name: "Retry episode analysis" }),
    ).toBeTruthy();
    expect(mocks.scan).toHaveBeenCalledOnce();
    fireEvent.click(
      screen.getByRole("button", { name: "Retry episode analysis" }),
    );
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(2));
  },
);
it("does not request AI when the daily allowance is used", async () => {
  mocks.status.mockResolvedValue({ ...allowance, used: 10, remaining: 0 });
  render(
    createElement(EpisodeDiscoveryPanel, {
      episodes: [episode],
      items: [],
      onAdded: () => {},
    }),
  );
  await screen.findByText("10 / 10 today");
  expect(mocks.scan).not.toHaveBeenCalled();
  expect(
    screen
      .getByRole("button", { name: "Today’s 10 discoveries are saved" })
      .hasAttribute("disabled"),
  ).toBe(true);
});
