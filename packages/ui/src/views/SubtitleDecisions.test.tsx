// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SubtitleDecisions from "./SubtitleDecisions";
import SubtitleContext from "./SubtitleContext";
import { api } from "../lib/instances";
const request = vi.hoisted(() => vi.fn());
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: request,
}));
afterEach(() => {
  cleanup();
  request.mockReset();
  vi.restoreAllMocks();
});
const item = {
  id: "one",
  lang: "ja",
  kind: "hover",
  state: "candidate",
  lineText: "雨が降った。",
  focus: "雨が降る",
  meaning: "to rain",
  lineStartMs: 1200,
  episodeId: "episode-one",
};
async function open() {
  request.mockImplementation(async (path: string) =>
    path
      ? {}
      : {
          items: [item],
          aiDecisions: [
            {
              ...item,
              status: "saved",
              pick: {
                focus: item.focus,
                quote: "雨が降った",
                targetLemmas: ["雨", "降る"],
              },
              evidence: ["雨", "降る", "別"].map((lemma) => ({
                lemma,
                status: "status-" + lemma,
                priorExposureDays: 1,
                reviews: 2,
              })),
            },
          ],
        },
  );
  const view = render(
    <SubtitleDecisions lang="ja" close={vi.fn()} hoverLimit={3} />,
  );
  fireEvent.click(await screen.findByText("Why this word?"));
  return view;
}
it("shows the evidence and marks the attested quote", async () => {
  await open();
  expect(screen.queryByText("status-降る")).toBeTruthy();
  expect(screen.queryByText("status-雨")).toBeTruthy();
  expect(screen.queryByText("status-別")).toBeNull();
  expect(document.querySelector("mark")?.textContent).toBe("雨が降った");
});
it("closes stale evidence and actions on language changes", async () => {
  const { rerender } = await open();
  rerender(<SubtitleDecisions lang="es" close={vi.fn()} hoverLimit={3} />);
  await screen.findByText("No matching subtitle decisions.");
  expect(screen.queryByText("Learning evidence") === null).toBe(true);
  expect(screen.queryByText("Accept")).toBeNull();
  expect(request.mock.calls.some((c) => c[1] === "PUT")).toBe(false);
});

function decisions(events: unknown[], current = item) {
  request.mockImplementation(async (path: string) =>
    path ? {} : { items: [current], aiDecisions: events },
  );
  return render(<SubtitleDecisions lang="ja" close={vi.fn()} hoverLimit={3} />);
}
const event = {
  ...item,
  status: "saved",
  reason: "Recorded suggestion",
  checkedAtMs: 10,
  pick: { focus: item.focus, quote: "雨が降った", targetLemmas: ["降る"] },
  evidence: [
    { lemma: "降る", surface: "降った", status: "attested" },
    { lemma: "降る", surface: "降って", status: "wrong form" },
  ],
};

it.each([
  { lineText: "昨日の天気。" },
  { pick: { ...event.pick, focus: "別" } },
  { pick: { ...event.pick, quote: "雪が降った" } },
])("does not borrow a reason from a conflicting source %#", async (patch) => {
  decisions([{ ...event, ...patch }]);
  fireEvent.click(await screen.findByText("Why this word?"));
  expect(screen.queryAllByText(event.reason)).toHaveLength(0);
  expect(screen.queryByText("attested")).toBeNull();
  expect(screen.getByText("Learning evidence")).toBeTruthy();
});

it("uses one recent assessment and only its attested form", async () => {
  decisions([{ ...event, checkedAtMs: 1, reason: "Older" }, event]);
  await screen.findByText(event.reason);
  expect(screen.queryByText("Older")).toBeNull();
  fireEvent.click(screen.getByText("Why this word?"));
  expect(screen.queryByText("attested")).toBeTruthy();
  expect(screen.queryByText("wrong form")).toBeNull();
});

it("marks wrapped dialogue using the original cue spacing", async () => {
  const lineText = "昨日は雨が\n降った。";
  decisions([{ ...event, lineText }], { ...item, lineText });
  fireEvent.click(await screen.findByText("Why this word?"));
  expect(document.querySelector("mark")?.textContent).toBe("雨が\n降った");
  expect(screen.queryByText("attested")).toBeTruthy();
});

it("recognizes the same lemma in two forms in one cue", async () => {
  const cue = { ...item, lineText: "食べる？ 昨日食べた。", focus: "食べる" };
  decisions(
    [
      {
        ...event,
        ...cue,
        pick: {
          focus: cue.focus,
          quote: "昨日食べた。",
          targetLemmas: [cue.focus],
        },
        evidence: [{ lemma: cue.focus, surface: "食べる", status: "studied" }],
      },
    ],
    cue,
  );
  fireEvent.click(await screen.findByText("Why this word?"));
  expect(screen.queryByText("studied")).toBeTruthy();
});

it.each([{ episodeId: "episode-two" }, { lineStartMs: 8000 }])(
  "keeps a decision pending if the saved cue differs %#",
  async (changed) => {
    decisions([event]);
    const accept = await screen.findByText("Accept");
    request.mockResolvedValueOnce({
      ...item,
      ...changed,
      state: "scheduled",
    });
    fireEvent.click(accept);
    await screen.findByText(/Couldn’t update this card/);
    expect(screen.getByText("Accept")).toBeTruthy();
    const first = request.mock.calls.find((c) => c[1] === "PUT")!;
    expect(first[2].actionId).toBeTruthy();
    request.mockResolvedValueOnce({ ...item, state: "scheduled" });
    fireEvent.click(accept);
    await screen.findByText("Accepted", { selector: "span" });
    expect(request.mock.calls.at(-1)?.[2]).toEqual(first[2]);
  },
);

it("drops visible translations on a local server change", async () => {
  const previous = api.hasBaseUrl ? api.baseUrl : "";
  try {
    vi.spyOn(api, "translate").mockResolvedValueOnce({
      text: "Private translation.",
      provider: "fixture",
    });
    render(<SubtitleContext line="雨だった。" lang="ja" focus="雨" />);
    fireEvent.click(screen.getByText("Show translation"));
    await screen.findByText("Private translation.");
    act(() => api.setBaseUrl("http://127.0.0.1:25868"));
    expect(screen.queryByText("Private translation.")).toBeNull();
    expect(screen.getByText("Show translation")).toBeTruthy();
  } finally {
    cleanup();
    api.setBaseUrl(previous);
  }
});

it("drops a delayed translation after changing cues", async () => {
  let resolve!: (result: Awaited<ReturnType<typeof api.translate>>) => void;
  vi.spyOn(api, "translate").mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { rerender } = render(
    <SubtitleContext line="雨だった。" lang="ja" focus="雨" />,
  );
  fireEvent.click(screen.getByText("Show translation"));
  rerender(<SubtitleContext line="雪だった。" lang="ja" focus="雪" />);
  await act(async () => resolve({ text: "It rained.", provider: "fixture" }));
  expect(screen.queryByText("It rained.")).toBeNull();
  expect(screen.getByText("Show translation")).toBeTruthy();
});
