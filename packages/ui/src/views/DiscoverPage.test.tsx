// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import DiscoverPage from "./DiscoverPage";
import { api } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import {
  emptyReadingProgress,
  type EpisodeReadingSource,
  type ReadingSummary,
} from "../lib/reading";
import type { WordsBuckets } from "../lib/types";

vi.mock("../lib/useReadingSummaries", () => ({
  useReadingSummaries: vi.fn(),
}));
vi.mock("../lib/appLang", async (original) => ({
  ...(await original<typeof import("../lib/appLang")>()),
  useAppLang: vi.fn(),
}));
vi.mock("./ReadingPage", () => ({
  inProgress: () => false,
  shelfProgress: () => "At the beginning",
}));
vi.mock("./MediaPage", () => ({ default: () => null }));

const book: ReadingSummary = {
  id: "tea",
  lang: "en-US",
  title: "Morning tea",
  author: "Tess",
  version: 1,
  updatedAtMs: 1,
  sentenceCount: 2,
  progress: emptyReadingProgress(),
  durationMs: 2000,
};
const source: EpisodeReadingSource = {
  kind: "episode",
  episodeKey: "tea",
  episodeId: "episode-1",
  captureId: null,
  showTitle: "A tour",
  showKey: "tour",
  transcriptHash: "tea",
  sidecarHash: "revision",
  audioMd5: null,
  adapterVersion: 1,
  transcriptScope: "raw-track",
  audioCoverage: "none",
};
const episode = {
  ...book,
  source,
  id: "tour-1",
  title: "Coffee",
  lang: "en-us",
};
const shelf = (...books: ReadingSummary[]) => {
  vi.mocked(useReadingSummaries).mockReturnValue({ books, error: false });
};
const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const hidden = () =>
  JSON.stringify(["soak.picks.hidden", readingAccountScope(), "en"]);
const stored = (lang: string, format: string) =>
  localStorage.setItem(
    "soak.picks." + readingAccountScope() + "." + lang,
    JSON.stringify({ format }),
  );
const sample = { words: new Set(["tea"]), speed: 60 };

beforeEach(() => {
  api.setToken("dev:tea");
  vi.mocked(useAppLang).mockReturnValue("en");
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { tea: "known" },
  });
  vi.spyOn(
    ReadingRepository.prototype,
    "recommendationSample",
  ).mockResolvedValue(sample);
  shelf(book);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
  localStorage.clear();
});

it("filters before rounding the displayed estimate", async () => {
  const vocab = Array.from({ length: 39 }, (_, i) => "tea-" + i);
  const buckets: WordsBuckets["buckets"] = {};
  vocab.forEach((w, i) => {
    buckets[w] = i < 35 ? "known" : "new";
  });
  vi.mocked(api.wordsBuckets).mockResolvedValue({ buckets });
  vi.mocked(ReadingRepository.prototype.recommendationSample).mockResolvedValue(
    { speed: 120000 / 1199, words: new Set(vocab) },
  );
  render(<DiscoverPage picks />);
  await screen.findByText(/among 39/);
  choose("Maximum pace", "100");
  expect(screen.queryByText("Morning tea")).toBeNull();
  choose("Maximum pace", "150");
  expect(screen.getByText("Morning tea")).toBeTruthy();
  choose("Minimum familiarity", "90");
  expect(screen.queryByText("Morning tea")).toBeNull();
  choose("Minimum familiarity", "75");
  expect(screen.getByText("Morning tea")).toBeTruthy();
});

it("uses local pace before vocabulary arrives", async () => {
  let release!: (value: WordsBuckets) => void;
  vi.mocked(api.wordsBuckets).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  render(<DiscoverPage picks />);
  choose("Maximum pace", "100");
  await screen.findByText(/60 words\/min/);
  expect(screen.getByText("Morning tea")).toBeTruthy();
  choose("Minimum familiarity", "90");
  expect(screen.queryByText(/No more titles/)).toBeNull();
  expect(screen.getByRole("status").textContent).toMatch(/checking/i);
  await act(async () => release({ buckets: { tea: "known" } }));
  await screen.findByText(/100% familiar among 1/);
  expect(api.wordsBuckets).toHaveBeenCalledTimes(1);
});

it("ignores a previous language's delayed vocabulary", async () => {
  let release!: (value: WordsBuckets) => void;
  vi.mocked(api.wordsBuckets)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValueOnce({ buckets: { tea: "word_box" } });
  const view = render(<DiscoverPage picks />);
  vi.mocked(useAppLang).mockReturnValue("es");
  shelf({ ...book, lang: "es", title: "Té" });
  view.rerender(<DiscoverPage picks />);
  await screen.findByText(/0% familiar among 1/);
  await act(async () => release({ buckets: { tea: "known" } }));
  expect(screen.getByText(/0% familiar among 1/)).toBeTruthy();
  expect(screen.queryByText("Morning tea")).toBeNull();
});

it("keeps unknown estimates visible until explicitly filtered", async () => {
  vi.mocked(api.wordsBuckets).mockRejectedValueOnce(Error("offline"));
  vi.mocked(
    ReadingRepository.prototype.recommendationSample,
  ).mockRejectedValueOnce(Error("uncached"));
  render(<DiscoverPage picks />);
  await screen.findByText(/Pace unavailable/);
  expect(screen.getByText(/Familiarity unavailable/)).toBeTruthy();
  choose("Maximum pace", "100");
  await screen.findByText(/No more titles/);
  choose("Maximum pace", "");
  choose("Minimum familiarity", "50");
  expect(screen.queryByText("Morning tea")).toBeNull();
  fireEvent.click(screen.getByText("Clear filters"));
  expect(screen.getByText("Morning tea")).toBeTruthy();
});

it("combines normalized vocabulary using the strongest evidence", async () => {
  vi.mocked(api.wordsBuckets).mockResolvedValue({
    buckets: { " Tea ": "known", ＴＥＡ: "new", tea: "word_box" },
  });
  render(<DiscoverPage picks />);
  await screen.findByText(/100% familiar among 1/);
  expect(screen.queryByText(/Practice words/)).toBeNull();
});

it("resets the format for each account and language", async () => {
  stored("en", "shows");
  stored("es", "books");
  shelf(book, episode);
  const view = render(<DiscoverPage picks />);
  expect(screen.queryByText("Morning tea")).toBeNull();
  expect(screen.getByText("Coffee")).toBeTruthy();
  vi.mocked(useAppLang).mockReturnValue("es");
  shelf({ ...book, lang: "es", title: "Infusión" });
  view.rerender(<DiscoverPage picks />);
  expect(screen.getByText("Infusión")).toBeTruthy();
  api.setToken("dev:fresh");
  view.rerender(<DiscoverPage picks />);
  await screen.findByText(/100% familiar/);
  expect(screen.getByDisplayValue("All formats")).toBeTruthy();
});

it("keeps hidden revisions separate from same-key books", async () => {
  localStorage.setItem(hidden(), JSON.stringify([episode.id]));
  const next = { ...episode, id: "tour-2", updatedAtMs: 2 };
  shelf(book, episode, next);
  const view = render(<DiscoverPage picks />);
  await screen.findByText("Morning tea");
  expect(screen.queryByText("Coffee")).toBeNull();
  view.unmount();
  shelf(book, next);
  render(<DiscoverPage picks />);
  await screen.findByText("Morning tea");
  expect(screen.queryByText("Coffee")).toBeNull();
  fireEvent.click(screen.getByText("Show hidden titles"));
  await screen.findByText("Coffee");
  expect(JSON.parse(localStorage.getItem(hidden())!)).toEqual([]);
});

it("scopes hidden titles to one learner", async () => {
  const view = render(<DiscoverPage picks />);
  await screen.findByText(/100% familiar/);
  fireEvent.click(screen.getByText("Hide"));
  await screen.findByText(/No more titles/);
  api.setToken("dev:fresh");
  view.rerender(<DiscoverPage picks />);
  await screen.findByText("Morning tea");
  expect(screen.queryByText("Show hidden titles")).toBeNull();
  api.setToken("dev:tea");
  view.rerender(<DiscoverPage picks />);
  await screen.findByText("Show hidden titles");
  expect(screen.queryByText("Morning tea")).toBeNull();
});

it("matches regional tags without regard to letter case", async () => {
  shelf(
    book,
    { ...episode, source: { ...source, episodeKey: "other" } },
    { ...book, id: "rain", title: "Rain", lang: "en-GB" },
  );
  const view = render(<DiscoverPage picks />);
  choose("Language tag", "en-US");
  expect(screen.getByText("Coffee")).toBeTruthy();
  expect(screen.queryByText("Rain")).toBeNull();
  expect(screen.getByLabelText("Language tag").children).toHaveLength(3);
  await waitFor(() =>
    expect(screen.getAllByText(/100% familiar/)).toHaveLength(2),
  );
  shelf(episode, { ...book, id: "rain", title: "Rain", lang: "en-GB" });
  view.rerender(<DiscoverPage picks />);
  expect(screen.getByDisplayValue("en-us")).toBeTruthy();
  expect(screen.queryByText("Rain")).toBeNull();
  shelf({ ...book, id: "rain", title: "Rain", lang: "en-GB" });
  view.rerender(<DiscoverPage picks />);
  expect(screen.getByDisplayValue("Any region")).toBeTruthy();
  await screen.findByText("Rain");
});
