// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { api } from "../lib/instances";
import { ApiError } from "../lib/api";
import { useAppLang } from "../lib/appLang";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import { emptyReadingProgress } from "../lib/reading";
import DiscoverPage from "./DiscoverPage";
import { preferences } from "./Recommendations";

vi.mock("../lib/useReadingSummaries", () => ({
  useReadingSummaries: vi.fn(),
}));
vi.mock("../lib/appLang", async (original) => ({
  ...(await original<typeof import("../lib/appLang")>()),
  useAppLang: vi.fn(),
}));
vi.mock("./MediaPage", () => ({ default: () => null }));
vi.mock("./ReadingPage", () => ({
  inProgress: () => false,
  shelfProgress: () => "At the beginning",
}));

const hit = { tmdbId: 8, title: "The lake", year: 2026, posterUrl: null };
const click = (name: string) =>
  fireEvent.click(screen.getByRole("button", { name }));
const choose = (name: string, value: string) =>
  fireEvent.change(screen.getByLabelText(name), { target: { value } });
const search = (type = "Show") => {
  choose(type + " name", "lake");
  click("Search");
};
beforeEach(() => {
  api.setToken("dev:lake");
  vi.mocked(useReadingSummaries).mockReturnValue({ books: [], error: false });
  vi.mocked(useAppLang).mockReturnValue("en");
  vi.spyOn(api, "getReviewOverview").mockRejectedValue(Error("offline"));
  vi.spyOn(api, "engagementStats").mockRejectedValue(Error("offline"));
  vi.spyOn(api, "listApiKeys").mockRejectedValue(Error("offline"));
  vi.spyOn(api, "mediaSearch").mockResolvedValue({ results: [hit] });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
  localStorage.clear();
});

it("retries an empty shelf search without fake results", async () => {
  vi.mocked(api.mediaSearch).mockRejectedValueOnce(Error("offline"));
  render(<DiscoverPage picks />);
  click("Search catalog");
  expect(screen.getByText(/language, pace and transcript/i)).toBeTruthy();
  expect(api.mediaSearch).not.toHaveBeenCalled();
  search();
  await screen.findByText("Retry search");
  expect(screen.queryByText(hit.title)).toBeNull();
  click("Retry search");
  await screen.findByText(hit.title);
  expect(api.mediaSearch).toHaveBeenCalledTimes(2);
  expect(api.mediaSearch).toHaveBeenLastCalledWith("lake", "tv");
});

it("keeps the catalog usable when the shelf request fails", async () => {
  vi.mocked(useReadingSummaries).mockReturnValue({
    books: undefined,
    error: true,
  });
  render(<DiscoverPage picks />);
  expect(screen.getByRole("alert").textContent).toContain("library");
  click("Search catalog");
  search();
  await screen.findByText(hit.title);
});

it("isolates hidden matches by type, learner and language", async () => {
  const start = () => {
    const view = render(<DiscoverPage picks />);
    click("Search catalog");
    search();
    return view;
  };
  const first = start();
  await screen.findByText(hit.title);
  click("Hide The lake 2026");
  expect(screen.queryByText(hit.title)).toBeNull();
  click("Movies");
  search("Film");
  await screen.findByText(hit.title);
  expect(api.mediaSearch).toHaveBeenLastCalledWith("lake", "movie");
  first.unmount();
  api.setToken("dev:other");
  const other = start();
  await screen.findByText(hit.title);
  other.unmount();
  api.setToken("dev:lake");
  vi.mocked(useAppLang).mockReturnValue("es");
  const language = start();
  await screen.findByText(hit.title);
  language.unmount();
  vi.mocked(useAppLang).mockReturnValue("en");
  start();
  await screen.findByText(/All matching titles are hidden/);
  expect(screen.queryByText(hit.title)).toBeNull();
  click("Show hidden matches");
  await screen.findByText(hit.title);
});

it("remembers and resets saved titles with format, difficulty and pace", () => {
  const view = render(<DiscoverPage picks />);
  click("Recommendations");
  choose("Default format", "movies");
  choose("Difficulty", "Comfortable");
  choose("Speaking pace", "Slower");
  fireEvent.click(screen.getByRole("switch", { name: /Include saved/ }));
  click("See my picks");
  view.unmount();
  expect(preferences("en")).toMatchObject({
    format: "movies",
    pace: "Slower",
    difficulty: "Comfortable",
    includeSaved: false,
  });
  expect(preferences("es").includeSaved).toBe(true);
  api.setToken("dev:other");
  expect(preferences("en").includeSaved).toBe(true);
  api.setToken("dev:lake");
  render(<DiscoverPage picks />);
  expect(screen.getByText(/Saved titles are off/)).toBeTruthy();
  click("Search catalog");
  expect(screen.getByLabelText("Film name")).toBeTruthy();
  click("Close Find a title");
  click("Recommendations");
  click("Reset");
  click("See my picks");
  expect(preferences("en")).toMatchObject({
    format: "all",
    pace: "Any speed",
    difficulty: "Balanced",
    includeSaved: true,
  });
  expect(screen.queryByText(/Saved titles are off/)).toBeNull();
});

it("can exclude an actual saved book and bring it back", async () => {
  vi.mocked(useReadingSummaries).mockReturnValue({
    error: false,
    books: [
      {
        id: "tea",
        title: "Green tea",
        author: "A",
        lang: "en",
        durationMs: null,
        sentenceCount: 1,
        version: 1,
        updatedAtMs: 2,
        progress: emptyReadingProgress(),
      },
    ],
  });
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({ buckets: {} });
  render(<DiscoverPage picks />);
  await screen.findByText("Green tea");
  click("Recommendations");
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByRole("switch", { name: /Include saved/ }));
  click("See my picks");
  expect(screen.queryByText("Green tea")).toBeNull();
  click("Recommendations");
  click("Reset");
  click("See my picks");
  await screen.findByText("Green tea");
});

it("retries an unconfigured provider and distinguishes remakes", async () => {
  vi.mocked(api.mediaSearch)
    .mockRejectedValueOnce(new ApiError(501, "unavailable"))
    .mockResolvedValue({
      results: [hit, { ...hit, tmdbId: 12, year: 1992 }],
    });
  render(<DiscoverPage picks />);
  click("Search catalog");
  search();
  await screen.findByText(/isn't configured/);
  click("Retry search");
  const hide = await screen.findByRole("button", {
    name: "Hide The lake 1992",
  });
  hide.focus();
  fireEvent.click(hide);
  expect(document.activeElement).toBe(screen.getByLabelText("Show name"));
  expect(screen.getByText("2026")).toBeTruthy();
  expect(screen.queryByText("1992")).toBeNull();
  click("Movies");
  search("Film");
  await screen.findByText("1992");
  expect(screen.queryByText("Show hidden matches")).toBeNull();
  click("Hide The lake 2026");
  click("Show hidden matches");
  click("Shows");
  search();
  await screen.findByText("2026");
  expect(screen.queryByText("1992")).toBeNull();
  click("Show hidden matches");
  expect(screen.getByText("1992")).toBeTruthy();
});

it("does not fetch the saved shelf when excluded", () => {
  render(<DiscoverPage picks />);
  click("Recommendations");
  fireEvent.click(screen.getByRole("switch", { name: /Include saved/ }));
  click("See my picks");
  vi.mocked(useReadingSummaries).mockClear();
  click("Search catalog");
  expect(useReadingSummaries).not.toHaveBeenCalled();
});
