// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReviewCardDetails from "./ReviewCardDetails";
import { api } from "../lib/instances";
import * as study from "../lib/studyApi";
import * as words from "../lib/wordExamples";
import { readCardDisplay } from "../lib/reviewCard";
import type { WatchReviewItem } from "../lib/watchReview";

const { load, notes } = vi.hoisted(() => ({ load: vi.fn(), notes: vi.fn() }));
vi.mock("../lib/reviewCard", async (original) => ({
  ...(await original<typeof import("../lib/reviewCard")>()),
  loadReviewCard: load,
}));

const line = "🌅夕暮れに切符を買う。明日も明日も。";
const item = {
  id: "synthetic",
  episodeId: "synthetic",
  lang: "ja",
  focus: "明日",
  lineText: line,
} as WatchReviewItem;
const html =
  '<div class="reading">アシタ</div><div class="pitch">Pitch for ashita</div>' +
  '<div class="section"><div class="section-title">Examples</div>' +
  "<p>Example for ashita</p></div>" +
  '<div class="section"><div class="section-title">In Context</div>' +
  "<p>Notes for ashita</p></div>";

function details(reading?: string, offset = line.lastIndexOf("明日")) {
  return (
    <ReviewCardDetails
      item={item}
      kanjiFirst
      display={{
        ...readCardDisplay(),
        screenshot: false,
        examples: true,
        kanji: false,
      }}
      onStudyNotes={notes}
      occurrence={{ text: "明日", reading, offset }}
    />
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it.each(["reader", "episode", "mixed"])(
  "reserves automatic passage examples for a verified %s selection",
  async (mode) => {
    vi.spyOn(study, "studyApi").mockReturnValue(api);
    const examples = vi.spyOn(words, "loadWordExamples").mockResolvedValue({
      examples: [],
      explanation: "First occurrence only",
    });
    load.mockResolvedValue({ source: "savi", html, media: {}, enriched: true });
    const selected = {
      text: "明日",
      offset: line.indexOf("明日"),
      reading: "あした",
    };
    const renderChoice = (occurrence: typeof selected) => (
      <ReviewCardDetails
        item={item}
        kanjiFirst={mode === "reader"}
        episodeCard={mode === "episode"}
        insideSheet={mode === "mixed"}
        studyContext={"前の行\n[SELECTED LINE]\n次の行"}
        display={{ ...readCardDisplay(), screenshot: false, kanji: false }}
        occurrence={occurrence}
      />
    );
    const { rerender } = render(renderChoice(selected));
    if (mode === "reader") {
      await screen.findByText("First occurrence only");
      expect(examples).toHaveBeenCalledWith(item, expect.any(String), selected);
    } else {
      await screen.findByText("アシタ");
      expect(examples).not.toHaveBeenCalled();
    }
    rerender(
      renderChoice({
        ...selected,
        reading: "あす",
        offset: line.lastIndexOf("明日"),
      }),
    );
    expect(screen.queryByText("First occurrence only")).toBeNull();
    expect(screen.queryByText("Pitch for ashita")).toBeNull();
  },
);

it("retains details for a matching reading after an emoji", async () => {
  load.mockResolvedValue({ source: "anki", html, media: {}, enriched: true });
  render(details("あした", line.indexOf("明日")));
  expect(await screen.findByText("Pitch for ashita")).toBeTruthy();
  expect(screen.getByText("Example for ashita")).toBeTruthy();
  await waitFor(() =>
    expect(notes).toHaveBeenLastCalledWith(
      expect.stringContaining("Notes for ashita"),
    ),
  );
});

it.each(["あす", undefined])(
  "does not reuse an earlier reading for %s",
  async (reading) => {
    load.mockResolvedValue({ source: "anki", html, media: {}, enriched: true });
    const { rerender } = render(details("あした", line.indexOf("明日")));
    await screen.findByText("Pitch for ashita");
    rerender(details(reading));
    expect(screen.queryByText("Pitch for ashita")).toBeNull();
    expect(screen.queryByText("Example for ashita")).toBeNull();
    expect(screen.queryByText("Notes for ashita")).toBeNull();
    await waitFor(() => expect(notes).toHaveBeenLastCalledWith(""));
    rerender(details("あした", line.indexOf("明日")));
    expect(await screen.findByText("Pitch for ashita")).toBeTruthy();
  },
);

it("rejects a stale UTF-16 offset even for a matching reading", async () => {
  load.mockResolvedValue({ source: "anki", html, media: {}, enriched: true });
  const { rerender } = render(details("あした", line.indexOf("明日")));
  await screen.findByText("Pitch for ashita");
  rerender(details("あした", line.lastIndexOf("明日") - 1));
  expect(screen.queryByText("Pitch for ashita")).toBeNull();
  expect(notes).toHaveBeenLastCalledWith("");
});
