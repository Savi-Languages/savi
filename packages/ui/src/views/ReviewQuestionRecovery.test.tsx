// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReviewCardDetails from "./ReviewCardDetails";
import ReviewDetailsSheet from "./ReviewDetailsSheet";
import { readCardDisplay } from "../lib/reviewCard";
import type { WatchReviewItem } from "../lib/watchReview";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  answer: vi.fn(),
  review: vi.fn(async () => ({})),
}));
vi.mock("../lib/reviewCard", async (original) => ({
  ...(await original<typeof import("../lib/reviewCard")>()),
  loadReviewCard: mocks.load,
}));
vi.mock("../lib/readerAssistant", () => ({ readerAnswer: mocks.answer }));
vi.mock("../lib/watchReview", () => ({ watchReviewRequest: mocks.review }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const item = {
  id: "qa",
  lang: "ja",
  episodeId: "episode",
  episodeTitle: "Local episode",
  focus: "雨",
  lineText: "明日は雨です。",
  meaning: "rain",
  context: ["夕方。"],
} as WatchReviewItem;
const display = { ...readCardDisplay(), kanji: false, screenshot: false };

const mixed = (open: boolean, sentence = item.lineText) => (
  <ReviewDetailsSheet
    open={open}
    close={vi.fn()}
    display={display}
    lang={item.lang}
    word={item.focus}
    sentence={sentence}
    source=""
    meaning={item.meaning}
  >
    <p>Answer still visible</p>
  </ReviewDetailsSheet>
);
const episode = (row = item) => (
  <ReviewCardDetails item={row} episodeCard display={display} />
);
const button = (name: string) => screen.getByRole("button", { name });
const ask = () => fireEvent.click(button("Ask a follow-up"));

it("explains a missing mixed sentence without sending a question", () => {
  render(mixed(true, "  "));
  expect(screen.queryByText("Ask a follow-up")).toBeNull();
  expect(screen.getByText(/Sentence unavailable/)).toBeTruthy();
  expect(screen.getByText("Answer still visible")).toBeTruthy();
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.review).not.toHaveBeenCalled();
});

it("uses a subtitle in a language without rich details", async () => {
  render(
    episode({
      ...item,
      lang: "es",
      focus: "lluvia",
      lineText: "Hay lluvia.",
      meaning: "rain",
      context: [],
    }),
  );
  await screen.findByText(/Rich card details/);
  expect(screen.queryByText("Retry details")).toBeNull();
  fireEvent.click(button("Card details"));
  ask();
  mocks.answer.mockResolvedValueOnce("It is raining.");
  fireEvent.click(button("How is it used here?"));
  await screen.findByText("It is raining.");
  expect(mocks.answer.mock.calls[0][1]).toMatchObject({
    sentence: "Hay lluvia.",
    lang: "es",
    selected: "lluvia",
    context: "Hay lluvia.",
  });
  expect(mocks.load).not.toHaveBeenCalled();
  expect(mocks.review).not.toHaveBeenCalled();
});

it("keeps draft and focus while dictionary details arrive", async () => {
  let finish!: () => void;
  mocks.load.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            html: '<div class="reading">あめ</div>',
            media: {},
            source: "savi",
            enriched: false,
          });
      }),
  );
  render(episode());
  fireEvent.click(button("Card details"));
  ask();
  const field = screen.getByRole("textbox") as HTMLTextAreaElement;
  field.focus();
  fireEvent.change(field, { target: { value: "Why here?" } });
  await act(async () => finish());
  expect(screen.getAllByText("あめ").length).toBeGreaterThan(0);
  expect(screen.getByRole("textbox")).toBe(field);
  expect(document.activeElement).toBe(field);
  expect(field.value).toBe("Why here?");
  expect(mocks.answer).not.toHaveBeenCalled();
  expect(mocks.review).not.toHaveBeenCalled();
});

it.each(["mixed", "episode"])(
  "keeps a failed question, draft and permitted turns on %s answers",
  async (mode) => {
    const local = mode === "mixed";
    mocks.load.mockRejectedValueOnce(Error("details offline"));
    mocks.answer
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce("Here it means rain.")
      .mockResolvedValueOnce("Rain is the topic.");
    const view = render(local ? mixed(true) : episode());
    if (!local) {
      await screen.findByText(/Extra card details/);
      fireEvent.click(button("Card details"));
    }
    ask();
    fireEvent.click(button("How is it used here?"));
    await screen.findByText("Retry question");
    const draft = "What is the topic?";
    const input = () => screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(input(), { target: { value: draft } });
    fireEvent(window, new Event("savi:native-back", { cancelable: true }));
    expect(screen.queryByRole("textbox")).toBeNull();
    if (local) {
      view.rerender(mixed(false));
      view.rerender(mixed(true));
    } else {
      fireEvent(window, new Event("savi:native-back", { cancelable: true }));
      fireEvent.click(button("Card details"));
    }
    ask();
    expect(input().value).toBe(draft);
    fireEvent.click(button("Retry question"));
    await screen.findByText("Here it means rain.");
    expect(mocks.answer.mock.calls[1]).toEqual(mocks.answer.mock.calls[0]);
    fireEvent.click(button("Ask"));
    await screen.findByText("Rain is the topic.");
    expect(mocks.answer.mock.calls[2]).toEqual([
      "question",
      expect.objectContaining({
        selected: item.focus,
        sentence: item.lineText,
        context: local ? item.lineText : "夕方。",
      }),
      [
        { role: "user", content: "How is it used here?" },
        { role: "assistant", content: "Here it means rain." },
      ],
      draft,
      item.meaning,
    ]);
    expect(mocks.answer).toHaveBeenCalledTimes(3);
    expect(mocks.review).not.toHaveBeenCalled();
  },
);
