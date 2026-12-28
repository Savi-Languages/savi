// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import type { WordListResponse, WordListRow } from "../lib/types";
import WordList from "./WordList";

vi.mock("../lib/instances", () => ({ api: { wordsList: vi.fn() } }));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));

function page(lemma: string, total: number): WordListResponse {
  const word: WordListRow = {
    lemma,
    bucket: "known",
    exposures: 3,
    exposureDays: 2,
    lastSeenMs: 1,
    proficiency: 0.5,
    stability: null,
    difficulty: null,
    retrievability: null,
    urgency: null,
    dueAtMs: null,
  };
  return { words: [word], total, offset: 0, limit: 20, generatedAt: 1 };
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("can page a new filter before the old page returns", async () => {
  let finish!: (value: WordListResponse) => void;
  vi.mocked(api.wordsList)
    .mockResolvedValueOnce(page("first", 2))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(page("filtered", 2))
    .mockResolvedValueOnce(page("next", 2));
  render(<WordList />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  fireEvent.click(screen.getByRole("button", { name: /Word status/ }));
  fireEvent.click(screen.getByRole("button", { name: "Known" }));
  expect(await screen.findByText("filtered")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Load more" }));
  expect(await screen.findByText("next")).toBeTruthy();
  await act(async () => finish(page("stale", 2)));
  expect(screen.queryByText("stale")).toBeNull();
  expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
});

it("keeps loaded words and supports retry after a failed page", async () => {
  vi.mocked(api.wordsList)
    .mockResolvedValueOnce(page("first", 2))
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(page("second", 2));
  render(<WordList />);
  fireEvent.click(await screen.findByRole("button", { name: "Load more" }));
  expect(await screen.findByText("Couldn’t load more words.")).toBeTruthy();
  expect(screen.getByText("first")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("second")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(vi.mocked(api.wordsList).mock.calls.map(([, q]) => q?.offset)).toEqual(
    [0, 1, 1],
  );
});
