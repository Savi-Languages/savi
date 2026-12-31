// @vitest-environment jsdom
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
import { api } from "../lib/instances";
import { studyProgress } from "../lib/studyProgress";
import { notifyKnowledgeChanged } from "../lib/knowledgeChanges";
import * as service from "../lib/watchReview";
import type { WatchReviewItem } from "../lib/watchReview";
import SubtitlePreferences from "./SubtitlePreferences";

vi.mock("../lib/useSubtitleReviewPreferences", () => ({
  admissionLimits: [3],
  useSubtitleReviewPreferences: () => ({
    values: { saviDailyAdmissions: 3 },
    disabled: false,
  }),
}));

const marked: WatchReviewItem = {
  id: "video/1",
  lang: "ja",
  episodeId: "synthetic:1",
  episodeTitle: "On the coast",
  show: "A walk",
  lineStartMs: 18000,
  lineEndMs: 20600,
  lineText: "海だ。",
  focus: "海",
  meaning: "sea",
  kind: "bookmark",
  reason: "Saved while watching",
  bookmarked: false,
  state: "bookmark",
  feedback: "already_known",
  dismissed: false,
  createdAtMs: 100,
  dueAtMs: 0,
  learningKind: "vocabulary",
};
const other: WatchReviewItem = {
  ...marked,
  id: "other",
  bookmarked: true,
  lineStartMs: 30000,
  lineEndMs: 32000,
  admittedAtMs: 50,
};
const result = (item: WatchReviewItem): WatchReviewItem => ({
  ...item,
  feedback: null,
  state: item.admittedAtMs != null ? "scheduled" : "candidate",
});
const request = () => vi.mocked(service.watchReviewRequest);
const puts = () => request().mock.calls.filter((call) => call[1] === "PUT");
function items(
  rows: WatchReviewItem[],
  write = (item: WatchReviewItem) => Promise.resolve(result(item)),
) {
  request().mockImplementation(async <T,>(path = "", method = "GET") => {
    if (method === "GET") return { items: rows } as T;
    const row = rows.find((i) => "/" + encodeURIComponent(i.id) === path);
    if (!row || method !== "PUT") throw Error("Unexpected write");
    return (await write(row)) as T;
  });
}
function open() {
  const view = render(<SubtitlePreferences lang="ja" />);
  fireEvent.click(screen.getByRole("button", { name: "Words marked known" }));
  return view;
}
const undo = () => screen.findByRole("button", { name: "Undo Known" });
beforeEach(() => {
  api.setToken("dev:sv90-subtitle-correction");
  vi.spyOn(service, "watchReviewRequest");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
});

it("keeps the existing activity control and loads on demand", () => {
  render(<SubtitlePreferences lang="ja" />);
  expect(screen.getByText("AI activity and decisions")).toBeTruthy();
  expect(request()).not.toHaveBeenCalled();
});
it("can undo an unsaved subtitle mark after reopening", async () => {
  const stored = [marked];
  items(stored, async (row) => (stored[0] = result(row)));
  const first = open();
  await screen.findByText("海");
  expect(request().mock.calls[0][0]).toBe("?known=true");
  expect(puts()).toHaveLength(0);
  first.unmount();
  const second = open();
  fireEvent.click(await undo());
  await screen.findByText("No words marked known from subtitles.");
  expect(puts()).toHaveLength(1);
  expect(puts()[0][0]).toBe("/video%2F1");
  expect(puts()[0][2]).toEqual({
    rating: "undo_known",
    actionId: expect.any(String),
  });
  expect(stored[0]).toMatchObject({ state: "candidate", bookmarked: false });
  second.unmount();
  open();
  await screen.findByText("No words marked known from subtitles.");
  expect(puts()).toHaveLength(1);
});
it("keeps the word known in study until its last mark is undone", async () => {
  const progress = studyProgress();
  progress.confirm(marked);
  progress.confirm(other);
  items([marked, other]);
  open();
  const target = (await screen.findAllByRole("article")).find((row) =>
    row.textContent?.includes("0:30"),
  )!;
  fireEvent.click(within(target).getByRole("button", { name: "Undo Known" }));
  await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
  expect(progress.status(marked).known).toBe(true);
  fireEvent.click(await undo());
  await screen.findByText("No words marked known from subtitles.");
  expect(progress.status(marked).known).toBe(false);
});
it("restores a covered bookmark's schedule on undo", async () => {
  api.setToken("dev:sv90-covered");
  const progress = studyProgress();
  request().mockImplementation(async <T,>(path = "", method = "GET") => {
    if (method === "PUT") return result(other) as T;
    return { items: path ? [other] : [] } as T;
  });
  await progress.refresh(true);
  expect(progress.status(other).saved).toBe(true);
  expect(progress.status(other).learning).toBe(false);
  open();
  fireEvent.click(await undo());
  await screen.findByText("No words marked known from subtitles.");
  expect(progress.status(other)).toMatchObject({
    saved: true,
    known: false,
    learning: true,
  });
});
it("keeps the acknowledgement when a stale refresh completes", async () => {
  api.setToken("dev:sv90-stale-shelf");
  const progress = studyProgress();
  let complete!: (data: { items: WatchReviewItem[] }) => void;
  items([other]);
  request().mockReturnValueOnce(
    new Promise((resolve) => {
      complete = resolve;
    }),
  );
  const loading = progress.refresh(true);
  open();
  fireEvent.click(await undo());
  await screen.findByText("No words marked known from subtitles.");
  complete({ items: [] });
  await loading;
  expect(progress.status(other)).toMatchObject({
    saved: true,
    known: false,
    learning: true,
  });
});
it("undo leaves a retired source unavailable", async () => {
  api.setToken("dev:sv90-retired");
  const retired = {
    ...marked,
    episodeId: "",
    episodeTitle: "",
    show: "",
    lineText: "",
    textTiming: "untimed" as const,
    lineStartMs: 0,
    lineEndMs: 0,
  };
  items([retired], async (row) => ({ ...result(row), state: "scheduled" }));
  open();
  await screen.findByText("Source unavailable");
  fireEvent.click(await undo());
  await screen.findByText("No words marked known from subtitles.");
  expect(studyProgress().status(retired).learning).toBe(false);
});
it("keeps other marks and undoes only the chosen occurrence", async () => {
  items([marked, other]);
  open();
  const rows = await screen.findAllByRole("article");
  const target = rows.find((row) => row.textContent?.includes("0:30"))!;
  fireEvent.click(within(target).getByRole("button", { name: "Undo Known" }));
  await waitFor(() => expect(screen.getAllByRole("article")).toHaveLength(1));
  expect(screen.getByRole("article").textContent).toContain("0:18");
  expect(puts().map((c) => c[0])).toEqual(["/other"]);
  expect(screen.getByRole("status").textContent).toMatch(/another/i);
});
it("excludes other languages, books, listening and saves", async () => {
  items([
    marked,
    { ...marked, id: "en", lang: "en" },
    { ...marked, id: "audio", learningKind: "listening" },
    { ...marked, id: "plain", feedback: null },
    { ...marked, id: "book", episodeId: "reading:book:0" },
    { ...marked, id: "empty", focus: " " },
  ]);
  open();
  expect(await screen.findAllByRole("article")).toHaveLength(1);
  expect(puts()).toHaveLength(0);
});
it("retries with one action ID and prevents double taps", async () => {
  let count = 0;
  items([marked], async (row) => {
    if (++count === 1) throw Error("offline");
    return result(row);
  });
  open();
  const button = await undo();
  fireEvent.click(button);
  fireEvent.click(button);
  await screen.findByRole("alert");
  expect(puts()).toHaveLength(1);
  fireEvent.click(await undo());
  await screen.findByText("No words marked known from subtitles.");
  expect(puts()).toHaveLength(2);
  expect(puts()[0][2]).toEqual(puts()[1][2]);
});
it.each([other, marked, { ...result(marked), lineStartMs: 300 }])(
  "rejects a stale or different acknowledgement %#",
  async (reply) => {
    items([marked], async () => reply);
    open();
    fireEvent.click(await undo());
    await screen.findByRole("alert");
    expect(screen.getByText("海")).toBeTruthy();
  },
);
it("can retry a failed load and search by word, meaning or show", async () => {
  items([marked, { ...other, focus: "森", meaning: "forest", show: "Hills" }]);
  request().mockRejectedValueOnce(Error("offline"));
  open();
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await screen.findByText("海");
  const input = screen.getByRole("searchbox");
  for (const value of ["森", "forest", "HILLS"]) {
    fireEvent.change(input, { target: { value } });
    expect(screen.getByText("森")).toBeTruthy();
    expect(screen.queryByText("海")).toBeNull();
  }
  fireEvent.change(input, { target: { value: "not found" } });
  expect(screen.getByText("No matching words.")).toBeTruthy();
  expect(puts()).toHaveLength(0);
});

it("does not submit a previous account's undo", async () => {
  items([marked]);
  open();
  const button = await undo();
  api.setToken("dev:another");
  fireEvent.click(button);
  expect(puts()).toHaveLength(0);
});
it("drops a late correction after changing accounts", async () => {
  let finish!: (row: WatchReviewItem) => void;
  items(
    [marked],
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  open();
  fireEvent.click(await undo());
  items([]);
  act(() => {
    api.setToken("dev:another");
    notifyKnowledgeChanged();
  });
  await screen.findByText("No words marked known from subtitles.");
  await act(async () => finish(result(marked)));
  expect(screen.queryByText(/海/)).toBeNull();
  expect(puts()).toHaveLength(1);
});
