// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import CoastPage from "./CoastPage";
import LibraryHeader from "./LibraryHeader";
import { Shows } from "./studio/Shows";
import StatsPage from "./StatsPage";

vi.mock("../lib/appLang", () => ({
  langName: () => "Japanese",
  useAppLang: () => "ja",
}));
vi.mock("./EngagementStats", () => ({ default: () => null }));
vi.mock("./WordList", () => ({ default: () => <p>Word list</p> }));
// Exercise the real vocabulary entry even without frequency data.
vi.mock("../lib/instances", () => ({
  api: { wordsDistribution: () => Promise.reject({ status: 501 }) },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  history.replaceState(null, "", "/");
});

it("changes shelves in place and keeps all languages on Shows", () => {
  const replace = vi.spyOn(history, "replaceState");
  const depth = history.length;
  const { rerender } = render(<LibraryHeader shelf="shows" />);
  const library = () => within(screen.getByRole("group", { name: "Library" }));
  const shows = () => library().getByRole("button", { name: "Shows" });
  const books = () => library().getByRole("button", { name: "Books" });
  expect(library().getAllByRole("button")).toEqual([shows(), books()]);
  fireEvent.click(shows());
  expect(replace).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Show language"), {
    target: { value: "all" },
  });
  expect(location.pathname).toBe("/reading/shows");
  rerender(<LibraryHeader shelf="all" />);
  expect(shows().getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(shows());
  expect(location.pathname).toBe("/reading/shows");
  fireEvent.click(books());
  expect(location.pathname).toBe("/reading");
  rerender(<LibraryHeader shelf="books" actions={<button>Import</button>} />);
  expect(books().getAttribute("aria-pressed")).toBe("true");
  expect(screen.queryByLabelText("Show language")).toBeNull();
  expect(screen.getByText("Import")).toBeDefined();
  fireEvent.click(shows());
  expect(location.pathname).toBe("/relisten");
  expect(history.length).toBe(depth);
});

it("changes the Coast Library shelf without adding a history entry", () => {
  const depth = history.length;
  render(
    <CoastPage page="shows" onCommand={() => {}}>
      <Shows data={{ shows: [] }} />
    </CoastPage>,
  );
  const group = document
    .querySelector(".coast-studio")!
    .shadowRoot!.querySelector<HTMLElement>('[aria-label="Library"]')!;
  const shows = within(group).getByRole("button", { name: "Shows" });
  expect(shows.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(within(group).getByRole("button", { name: "Books" }));
  expect(location.pathname).toBe("/reading");
  expect(history.length).toBe(depth);
});

it("replaces the Stats section but pushes the word drill-down", async () => {
  const depth = history.length;
  const { rerender } = render(<StatsPage tab="words" />);
  const nav = document
    .querySelector(".coast-studio")!
    .shadowRoot!.querySelector<HTMLElement>('[aria-label="Stats sections"]')!;
  const time = within(nav).getByRole("button", { name: "Vocabulary" });
  expect(time.getAttribute("aria-current")).toBe("true");
  fireEvent.click(within(nav).getByRole("button", { name: "Time" }));
  expect(location.pathname).toBe("/stats");
  expect(history.length).toBe(depth);
  rerender(<StatsPage tab="words" />);
  expect(
    await screen.findByText(/Frequency bands aren't available/),
  ).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Browse all words" }));
  expect(history.length).toBe(depth + 1);
  rerender(<StatsPage tab="words" browse />);
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(screen.getByText("Word list")).toBeDefined();
  expect(screen.getByLabelText("Back to word stats")).toBeDefined();
});
