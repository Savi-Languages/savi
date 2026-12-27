// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ReadingShowsPage from "./ReadingShowsPage";
import { buildShowLibrary } from "../lib/showLibrary";
import type { LibraryEpisode } from "../lib/driveLibrary";

async function recording() {
  const button = await screen.findByRole("button", {
    name: /Recording details for S01E01.*日本語/,
  });
  fireEvent.click(button);
}
const mocks = vi.hoisted(() => ({
  prepare: vi.fn(),
  catalog: vi.fn(),
  navigate: vi.fn(),
}));
vi.mock("../lib/readingRepository", () => ({
  ReadingRepository: class {
    async list() {
      return { books: [] };
    }
  },
}));
vi.mock("../lib/episodeReadingLibrary", () => ({
  prepareEpisodeReading: mocks.prepare,
  loadReadingCatalog: mocks.catalog,
}));
vi.mock("../lib/navigation", () => ({
  goBack: vi.fn(),
  navigate: mocks.navigate,
}));
vi.mock("./RelistenPage", () => ({ ShowShelf: () => null }));
const episode: LibraryEpisode = {
  id: "test-episode",
  title: "S01E01",
  show: "Test show",
  showId: "series",
  source: "daemon",
  lang: "ja",
  lineCount: 1,
  durationMs: 1000,
  takeCount: 1,
};
const show = buildShowLibrary([episode]).shows[0].key;
const view = (showKey?: string) =>
  createElement(ReadingShowsPage, { showKey, search: ["", vi.fn()] });
beforeEach(() => {
  mocks.catalog.mockResolvedValue({ episodes: [episode], warnings: [] });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("shows the language and both actions without empty progress", async () => {
  render(view(show));
  expect(
    await screen.findByRole("button", { name: /Open S01E01/ }),
  ).toBeTruthy();
  expect(screen.getByText("日本語").getAttribute("lang")).toBe("ja");
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText("Not started")).toBeNull();
  await recording();
  expect(
    screen.getByRole("button", { name: /Play queue from S01E01/ }),
  ).toBeTruthy();
});

it("distinguishes and filters language versions of a show", async () => {
  const french = { ...episode, id: "fr-version", lang: "fr" };
  mocks.catalog.mockResolvedValue({
    episodes: [episode, french],
    warnings: [],
  });
  render(view(show));
  const select = await screen.findByRole("combobox");
  expect(
    screen.getByRole("button", { name: /Open S01E01.*日本語/ }),
  ).toBeTruthy();
  expect(
    screen.getByRole("button", { name: /Open S01E01.*français/i }),
  ).toBeTruthy();
  fireEvent.change(select, { target: { value: "current" } });
  expect(screen.getByRole("button", { name: /Open S01E01/ })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Test show" })).toBeTruthy();
  fireEvent.change(select, { target: { value: "all" } });
  expect(screen.getAllByRole("button", { name: /Open S01E01/ })).toHaveLength(
    2,
  );
});

it("retries the episode that failed to open", async () => {
  mocks.prepare
    .mockRejectedValueOnce(Error("Subtitles offline"))
    .mockResolvedValueOnce({ document: { id: "book" } });
  render(view(show));
  fireEvent.click(await screen.findByRole("button", { name: /Open S01E01/ }));
  const alert = await screen.findByRole("alert");
  fireEvent.click(
    within(alert.parentElement!).getByRole("button", {
      name: /Retry/,
    }),
  );
  await waitFor(() =>
    expect(mocks.navigate).toHaveBeenCalledWith({
      page: "reading",
      bookId: "book",
      showKey: show,
    }),
  );
  expect(mocks.prepare.mock.calls.map(([, ep]) => ep.id)).toEqual([
    episode.id,
    episode.id,
  ]);
  expect(mocks.catalog).toHaveBeenCalledTimes(1);
});

it("stays on the shelf after leaving a slow episode", async () => {
  let finish!: (value: unknown) => void;
  mocks.prepare.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const page = render(view(show));
  fireEvent.click(await screen.findByRole("button", { name: /Open S01E01/ }));
  expect(mocks.prepare).toHaveBeenCalledTimes(1);
  page.rerender(view());
  await act(async () => finish({ document: { id: "late-book" } }));
  expect(mocks.navigate).not.toHaveBeenCalled();
});

it("plays forward in the selected language without making a book", async () => {
  const next = { ...episode, id: "next", title: "S01E02" };
  const other = { ...episode, id: "other", lang: "fr" };
  mocks.catalog.mockResolvedValue({
    episodes: [next, other, episode],
    warnings: [],
  });
  render(view(show));
  await recording();
  fireEvent.click(
    await screen.findByRole("button", {
      name: /Play queue from S01E01.*日本語/,
    }),
  );
  expect(mocks.prepare).not.toHaveBeenCalled();
  expect(mocks.navigate).toHaveBeenCalledWith({
    page: "relisten",
    episode,
    view: "player",
    episodeQueue: [episode, next],
    showKey: show,
  });
});

it("keeps capture tools and requires confirmation to delete", async () => {
  const captured = { ...episode, takeCount: 2 };
  mocks.catalog.mockResolvedValue({ episodes: [captured], warnings: [] });
  render(view(show));
  await recording();
  const takes = await screen.findByRole("button", { name: /2 captures/ });
  fireEvent.click(takes);
  expect(mocks.navigate).toHaveBeenCalledWith({
    page: "relisten",
    episode: captured,
    view: "takes",
    showKey: show,
  });
  fireEvent.click(screen.getByRole("button", { name: /^Delete S01E01/ }));
  expect(screen.getByRole("button", { name: /Confirm deleting/ })).toBeTruthy();
  expect(mocks.prepare).not.toHaveBeenCalled();
});
