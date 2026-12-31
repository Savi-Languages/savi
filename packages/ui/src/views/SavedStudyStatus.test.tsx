// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { useSavedStudyStatus } from "./savedStudyStatus";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { clearPageSnapshots } from "../lib/usePageSnapshot";
import * as review from "../lib/watchReview";
import type { WatchReviewItem } from "../lib/watchReview";
import type { WordListRow } from "../lib/types";
import SavedPassages from "./SavedPassages";

vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/useHistorySources", () => ({
  useHistorySource: () => true,
  useHistorySources: () => new Set(),
}));

function saved(
  focus: string,
  patch: Partial<WatchReviewItem> = {},
): WatchReviewItem {
  return {
    id: focus,
    episodeId: "synthetic:1",
    episodeTitle: "Walk",
    show: "Story",
    lang: "ja",
    lineStartMs: 1000,
    lineEndMs: 2000,
    lineText: focus + "。",
    focus,
    meaning: "A synthetic meaning",
    kind: "bookmark",
    state: "bookmark",
    bookmarked: true,
    reason: "Saved while watching",
    createdAtMs: 1,
    dueAtMs: 0,
    dismissed: false,
    ...patch,
  };
}
const known = {
  state: "scheduled",
  feedback: "already_known",
  dismissed: true,
} as const;
const studying = { state: "scheduled", kind: "learn" } as const;
const listening = { ...studying, learningKind: "listening" } as const;

beforeEach(() => {
  api.setToken("dev:sv90-saved");
  vi.spyOn(review, "watchReviewRequest").mockResolvedValue({ items: [] });
  vi.spyOn(api, "getDict").mockRejectedValue(Error("offline"));
});
afterEach(() => {
  cleanup();
  clearPageSnapshots();
  vi.restoreAllMocks();
  api.setToken("");
});

function open(items: WatchReviewItem[]) {
  vi.mocked(review.watchReviewRequest).mockResolvedValue({ items });
  render(<SavedPassages />);
}
async function filter(label: string) {
  fireEvent.click(
    await screen.findByRole("button", { name: /^Saved status,/ }),
  );
  fireEvent.click(screen.getByRole("button", { name: label }));
}
async function currentStatus(
  items: WatchReviewItem[],
  bucket: WordListRow["bucket"],
) {
  const focus = items[0].focus;
  vi.spyOn(api, "wordsList").mockResolvedValue({
    words: [
      {
        lemma: focus,
        bucket,
        exposures: bucket === "new" ? 1 : 4,
        exposureDays: 1,
        lastSeenMs: 1,
        proficiency: 0.2,
        stability: null,
        difficulty: null,
        retrievability: null,
        urgency: null,
        dueAtMs: null,
      },
    ],
    total: 1,
    offset: 0,
    limit: 20,
    generatedAt: 1,
  });
  open(items);
  fireEvent.click(
    await screen.findByText(focus, { selector: ".saved-entry strong" }),
  );
  // Wait for the general vocabulary bucket before checking the decision.
  await screen.findByText("Encounters");
  return screen.getByText("Study status").nextElementSibling?.textContent;
}

it.each([
  ["known", known, "new", "Known"],
  ["scheduled", studying, "new", "Learning"],
  ["saved without an explicit decision", {}, "known", "Known"],
  ["seen without an explicit decision", {}, "new", "Seen once"],
] as const)(
  "shows the right encounter status for a %s subtitle",
  async (_, patch, bucket, expected) => {
    expect(await currentStatus([saved("雨", patch)], bucket)).toBe(expected);
  },
);

it("uses a separate schedule and excludes listening children", async () => {
  expect(
    await currentStatus(
      [
        saved("空"),
        saved("空", { ...studying, id: "vocabulary" }),
        saved("空", { ...listening, id: "sound" }),
      ],
      "new",
    ),
  ).toBe("Learning");
});

it("Known on a repeat overrides a hidden schedule", async () => {
  const items = [
    saved("花", studying),
    saved("花", { ...known, id: "known", lineStartMs: 3000, lineEndMs: 4000 }),
  ];
  open(items);
  await filter("Learning");
  expect(screen.queryAllByText("花")).toHaveLength(0);
});

it.each([
  ["active", studying, true],
  ["known", known, false],
  ["dismissed", { ...studying, dismissed: true }, false],
  ["listening only", listening, false],
  ["waiting to start", { state: "candidate" }, false],
] as const)(
  "filters %s saved subtitles by active vocabulary review",
  async (_, patch, present) => {
    open([saved("雨", patch), saved("川", studying)]);
    await filter("Learning");
    expect(screen.getByText("川")).toBeTruthy();
    expect(!!screen.queryByText("雨")).toBe(present);
  },
);

it("filters each status and restores all bookmarks", async () => {
  open([saved("林"), saved("鳥", studying), saved("船", known)]);
  await filter("Saved");
  expect(screen.getByText("1 word")).toBeTruthy();
  expect(screen.getByText("林")).toBeTruthy();
  expect(screen.queryByText("鳥")).toBeNull();
  expect(screen.queryByText("船")).toBeNull();
  await filter("Known");
  expect(screen.getByText("船")).toBeTruthy();
  expect(screen.queryByText("林")).toBeNull();
  await filter("All statuses");
  expect(screen.getByText("3 words")).toBeTruthy();
  for (const word of ["林", "鳥", "船"])
    expect(screen.getByText(word)).toBeTruthy();
});

it("counts one phrase and one moment across Saved tabs", async () => {
  open([saved("雨 の 日"), saved("", { id: "moment", lineText: "朝" })]);
  await screen.findByText("0 words");
  fireEvent.click(screen.getByRole("button", { name: "Phrases" }));
  expect(screen.getByText("1 phrase")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Moments" }));
  expect(screen.getByText("1 moment")).toBeTruthy();
});

function differentLists(
  savedItems: WatchReviewItem[],
  reviews?: WatchReviewItem[],
) {
  vi.mocked(review.watchReviewRequest).mockImplementation(
    async <T,>(path?: string) => {
      if (path === "?saved=true") return { items: savedItems } as T;
      if (!reviews) throw Error("Review temporarily unavailable");
      return { items: reviews } as T;
    },
  );
  render(<SavedPassages />);
}

it("keeps unsaved review rows out of Saved", async () => {
  const marks = [saved("雨"), saved("林", studying), saved("海", studying)];
  differentLists(marks, [
    saved("雨", { ...studying, id: "review", bookmarked: false }),
    saved("雪", { ...studying, bookmarked: false }),
    saved("海", {
      ...known,
      state: "bookmark",
      dismissed: false,
      id: "otherKnown",
      lineStartMs: 3000,
      lineEndMs: 4000,
      bookmarked: false,
    }),
  ]);
  await screen.findByText("雨");
  expect(screen.queryByText("雪")).toBeNull();
  await filter("Learning");
  expect(screen.getByText("雨")).toBeTruthy();
  expect(screen.queryByText("林")).toBeNull();
  expect(screen.queryByText("海")).toBeNull();
  await filter("Known");
  expect(screen.getByText("海")).toBeTruthy();
  expect(screen.queryByText("雨")).toBeNull();
});

it.each(["Known", "Saved"])(
  "keeps confirmed %s after removing another save during an outage",
  async (expected) => {
    const mark = saved("海", studying);
    const other = saved("風");
    const confirmed =
      expected === "Known"
        ? [
            saved("海", {
              id: "feedback",
              bookmarked: false,
              feedback: "already_known",
              lineStartMs: 3000,
            }),
          ]
        : [];
    vi.mocked(review.watchReviewRequest)
      .mockResolvedValueOnce({ items: confirmed })
      .mockRejectedValue(Error("offline"));
    const first = [mark, other];
    const { result, rerender } = renderHook(
      (rows: WatchReviewItem[]) => useSavedStudyStatus(rows),
      { initialProps: first },
    );
    await waitFor(() => expect(result.current(mark)).toBe(expected));
    await act(async () => rerender([{ ...mark }]));
    expect(result.current(mark)).toBe(expected);
    const changed = {
      ...mark,
      feedback: "already_known" as const,
      state: "bookmark" as const,
    };
    await act(async () => rerender([changed]));
    expect(result.current(changed)).toBe("Known");
  },
);

it("distinguishes removing a Known bookmark from undo", async () => {
  const first = saved("海", { ...known, id: "first", lineStartMs: 3000 });
  const other = saved("海", studying);
  const rows = [first, other];
  vi.mocked(review.watchReviewRequest)
    .mockResolvedValueOnce({ items: rows })
    .mockRejectedValue(Error("offline"));
  const { result, rerender } = renderHook(
    (items: WatchReviewItem[]) => useSavedStudyStatus(items),
    { initialProps: rows },
  );
  await act(async () => {});
  expect(result.current(other)).toBe("Known");
  await act(async () => rerender([{ ...other }]));
  expect(result.current(other)).toBe("Known");
  await act(async () =>
    rerender([{ ...first, feedback: undefined, dismissed: false }, other]),
  );
  expect(result.current(other)).toBe("Learning");
  await act(async () => rerender([other]));
  expect(result.current(other)).toBe("Learning");
});

it("ignores superseded replies after recovery", async () => {
  const mark = saved("海", studying);
  const knownElsewhere = saved("海", {
    ...known,
    id: "elsewhere",
    bookmarked: false,
  });
  let late!: (value: { items: WatchReviewItem[] }) => void;
  vi.mocked(review.watchReviewRequest)
    .mockResolvedValueOnce({ items: [knownElsewhere] })
    .mockRejectedValueOnce(Error("offline"))
    .mockReturnValueOnce(
      new Promise((resolve) => {
        late = resolve;
      }),
    )
    .mockResolvedValueOnce({ items: [mark] });
  const { result, rerender } = renderHook(
    (items: WatchReviewItem[]) => useSavedStudyStatus(items),
    { initialProps: [mark] },
  );
  await waitFor(() => expect(result.current(mark)).toBe("Known"));
  await act(async () => rerender([{ ...mark }]));
  expect(result.current(mark)).toBe("Known");
  await act(async () => rerender([{ ...mark }]));
  await act(async () => rerender([{ ...mark }]));
  expect(result.current(mark)).toBe("Learning");
  await act(async () => late({ items: [knownElsewhere] }));
  expect(result.current(mark)).toBe("Learning");
});

it("ignores delayed status replies from a previous account", async () => {
  const mark = saved("海", studying);
  let reply!: (value: { items: WatchReviewItem[] }) => void;
  vi.mocked(review.watchReviewRequest).mockReturnValueOnce(
    new Promise((resolve) => {
      reply = resolve;
    }),
  );
  const rows = [mark];
  const { result } = renderHook(() => useSavedStudyStatus(rows));
  api.setToken("dev:sv90-another");
  await act(async () => reply({ items: [] }));
  expect(result.current(mark)).toBe("Learning");
});

it("uses new Known feedback on a repeat during an outage", async () => {
  const mark = saved("海", studying);
  vi.mocked(review.watchReviewRequest)
    .mockResolvedValueOnce({ items: [] })
    .mockRejectedValue(Error("offline"));
  const { result, rerender } = renderHook(
    (rows: WatchReviewItem[]) => useSavedStudyStatus(rows),
    { initialProps: [mark] },
  );
  await waitFor(() => expect(result.current(mark)).toBe("Saved"));
  await act(async () =>
    rerender([mark, saved("海", { ...known, id: "later", lineStartMs: 3000 })]),
  );
  expect(result.current(mark)).toBe("Known");
});

it("keeps bookmark evidence when the separate review read fails", async () => {
  differentLists([saved("雨"), saved("林", studying)]);
  await screen.findByText("雨");
  expect(screen.getByText("林")).toBeTruthy();
  await filter("Learning");
  expect(screen.getByText("林")).toBeTruthy();
  expect(screen.queryByText("雨")).toBeNull();
});

it("matches legacy schedules by language and exact focus", async () => {
  const items = [
    saved("ABC", { kind: "learn", state: undefined }),
    saved("AB C", known),
    saved("abc", known),
    saved("ABC", { ...known, lang: "en", id: "en" }),
  ];
  open(items);
  await filter("Learning");
  expect(screen.getByText("ABC")).toBeTruthy();
});

it("shows Known even after a schedule clears", async () => {
  expect(
    await currentStatus(
      [saved("雨", { state: "bookmark", feedback: "already_known" })],
      "new",
    ),
  ).toBe("Known");
});
