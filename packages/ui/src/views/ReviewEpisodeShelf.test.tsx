// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReviewEpisodeShelf from "./ReviewEpisodeShelf";
import type { ShelfPage, ShelfQuery } from "../lib/reviewEpisodeShelf";
const episode = {
  key: "one",
  title: "Episode 1",
  show: "Show",
  ready: 2,
  saved: 2,
  nextDue: null,
};
const first: ShelfPage = { items: [], episodes: [episode], next: "later" };
const last: ShelfPage = {
  items: [],
  episodes: [{ ...episode, key: "two", title: "Episode 2" }],
  next: null,
};
const props = {
  lang: "ja",
  active: true,
  show: "Show",
  selectShow: vi.fn(),
  revision: 0,
  openLegacy: vi.fn(),
  sync: vi.fn(),
  start: vi.fn(),
};
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it(
  "keeps the focused episode usable " + "across a failed background refresh",
  async () => {
    let fail!: (e: Error) => void;
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockImplementationOnce(
        () =>
          new Promise((_, reject) => {
            fail = reject;
          }),
      );
    render(<ReviewEpisodeShelf {...props} fetchPage={fetchPage} />);
    const row = await screen.findByRole("button", {
      name: /Review Show, Episode 1/,
    });
    row.focus();
    fireEvent(document, new Event("visibilitychange"));
    await waitFor(() => expect(fetchPage).toHaveBeenCalledTimes(2));
    fireEvent(window, new Event("online"));
    expect(fetchPage).toHaveBeenCalledTimes(2);
    expect((row as HTMLButtonElement).disabled).toBe(false);
    await act(async () => fail(Error("Offline")));
    expect(document.activeElement).toBe(row);
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
it(
  "returns to a valid page when the last " +
    "page is emptied on another device",
  async () => {
    let empty = false;
    const fetchPage = vi.fn(async (query: ShelfQuery) =>
      query.after ? { ...last, episodes: empty ? [] : last.episodes } : first,
    );
    render(<ReviewEpisodeShelf {...props} fetchPage={fetchPage} />);
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
    await screen.findByRole("button", { name: /Review Show, Episode 2/ });
    empty = true;
    // The native shell also signals a return while the document is visible.
    fireEvent(window, new Event("online"));
    await screen.findByRole("button", { name: /Review Show, Episode 1/ });
    expect(screen.queryByText("No episodes ready to review.")).toBeNull();
    await waitFor(() =>
      expect(fetchPage.mock.calls.at(-1)?.[0].after).toBeUndefined(),
    );
    expect(
      screen.queryByRole("button", { name: /Review Show, Episode 2/ }),
    ).toBeNull();
  },
);

it("updates a page loaded before the phone went to sleep", async () => {
  const now = vi.spyOn(Date, "now");
  let release!: (result: ShelfPage) => void;
  const fetchPage = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          release = done;
        }),
    )
    .mockResolvedValue(last);
  render(<ReviewEpisodeShelf {...props} fetchPage={fetchPage} />);
  const wake = Date.now() + 10 * 60_000;
  now.mockReturnValue(wake);
  await act(async () => release(first));
  await screen.findByRole("button", { name: /Review Show, Episode 2/ });
  expect(fetchPage).toHaveBeenCalledTimes(2);
});

it(
  "keeps a quickly opened page when " + "the search text has not changed",
  async () => {
    vi.useFakeTimers();
    try {
      const fetchPage = vi.fn(async (query: ShelfQuery) =>
        query.after ? last : first,
      );
      render(<ReviewEpisodeShelf {...props} fetchPage={fetchPage} />);
      await act(async () => {});
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Load more" }));
      });
      const previous = screen.getByRole("button", {
        name: /Review Show, Episode 1/,
      });
      expect(
        screen.getByRole("button", { name: /Review Show, Episode 2/ }),
      ).toBeTruthy();
      expect((previous as HTMLButtonElement).disabled).toBe(false);
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect((previous as HTMLButtonElement).disabled).toBe(false);
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: " " },
      });
      act(() => {
        vi.advanceTimersByTime(250);
      });
      expect((previous as HTMLButtonElement).disabled).toBe(false);
      expect(fetchPage).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("retains the open list when a manual refresh goes offline", async () => {
  const fetchPage = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(Error("Offline"));
  render(<ReviewEpisodeShelf {...props} fetchPage={fetchPage} />);
  const row = await screen.findByRole("button", {
    name: /Review Show, Episode 1/,
  });
  fireEvent.click(screen.getByRole("button", { name: "Sync now" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("button", { name: /Review Show, Episode 1/ })).toBe(
    row,
  );
  expect((row as HTMLButtonElement).disabled).toBe(false);
});
