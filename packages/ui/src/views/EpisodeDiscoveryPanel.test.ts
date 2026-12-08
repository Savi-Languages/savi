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
const firstPage = async () => ({
  choices: [
    {
      key: episode.id,
      title: episode.title,
      show: episode.show,
      created: 1,
      open: async () => episode,
    },
  ],
});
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
        loadPage: firstPage,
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
        loadPage: firstPage,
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
        loadPage: firstPage,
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
      loadPage: firstPage,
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

it(
  "loads one recent choice for an opt-in " + "and waits for manual older scans",
  async () => {
    mocks.status.mockResolvedValue(allowance);
    mocks.scan.mockResolvedValue({ added: 0, summary: "Already studied." });
    const first = (await firstPage()).choices[0];
    const second = {
      ...first,
      key: "older",
      title: "Older recording",
      open: vi.fn(async () => ({ ...episode, id: "older" })),
    };
    const loadPage = vi.fn(
      async (_limit: number, after?: { computer?: string }) =>
        after
          ? { choices: [second] }
          : { choices: [first], next: { computer: "next" } },
    );
    const props = { items: [], onAdded: vi.fn(), loadPage };
    const view = render(
      createElement(EpisodeDiscoveryPanel, { ...props, expanded: false }),
    );
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(1));
    expect(loadPage).toHaveBeenCalledWith(1);
    view.rerender(
      createElement(EpisodeDiscoveryPanel, { ...props, expanded: true }),
    );
    await waitFor(() => expect(loadPage).toHaveBeenCalledWith(12));
    fireEvent.click(
      await screen.findByRole("button", { name: "More recordings" }),
    );
    await screen.findByRole("option", { name: /Older recording/ });
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "older" },
    });
    expect(second.open).not.toHaveBeenCalled();
    expect(mocks.scan).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Find useful words I missed" }),
    );
    await waitFor(() => expect(mocks.scan).toHaveBeenCalledTimes(2));
    expect(mocks.scan.mock.calls[1][0].id).toBe("older");
  },
);

it(
  "ends the loading state when the " + "allowance fails and can retry",
  async () => {
    mocks.status.mockRejectedValueOnce(Error("Offline"));
    mocks.status.mockResolvedValue({ ...allowance, enabled: false });
    render(
      createElement(EpisodeDiscoveryPanel, {
        items: [],
        onAdded: vi.fn(),
        loadPage: firstPage,
      }),
    );
    const retry = await screen.findByRole("button", {
      name: "Retry allowance " + "check",
    });
    expect(screen.queryByText("Checking allowance…")).toBeNull();
    fireEvent.click(retry);
    await screen.findByText("0 / 10 today");
    expect(mocks.scan).not.toHaveBeenCalled();
  },
);

it("renews the allowance after sleep without starting a new scan", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  const reset = Date.now() + 5_000;
  try {
    mocks.status
      .mockResolvedValueOnce({
        ...allowance,
        used: 10,
        remaining: 0,
        resetsAtMs: reset,
      })
      .mockResolvedValue({
        ...allowance,
        resetsAtMs: reset + 86_400_000,
      });
    const loadPage = vi.fn(firstPage);
    render(
      createElement(EpisodeDiscoveryPanel, {
        loadPage,
        items: [],
        onAdded: vi.fn(),
        expanded: false,
      }),
    );
    await act(async () => {});
    expect(screen.getByText("10 / 10 today")).toBeTruthy();
    expect(screen.queryByText(/will appear here after syncing/)).toBeNull();
    expect(loadPage).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(mocks.status).toHaveBeenCalledTimes(1);
    hidden.mockReturnValue(false);
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
    });
    expect(screen.getByText("0 / 10 today")).toBeTruthy();
    expect(loadPage).toHaveBeenCalledWith(1);
    expect(mocks.scan).not.toHaveBeenCalled();
  } finally {
    hidden.mockRestore();
    vi.useRealTimers();
  }
});
