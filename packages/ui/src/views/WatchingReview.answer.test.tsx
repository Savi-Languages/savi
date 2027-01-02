// @vitest-environment jsdom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { enter, first, mocks, setup } from "./WatchingReview.testFixtures";
import { api } from "../lib/instances";
import * as cards from "../lib/reviewCard";
import * as speech from "../lib/speech";
import { episodeSpeech, spokenLine } from "./review/episodeSpeech";

const card = {
  ...first,
  kind: "learn" as const,
  state: "scheduled" as const,
  focus: "寒い",
  lineText: "冬は寒いのでちょっぴり辛いです。",
  meaning: "cold (e.g. weather)",
  context: ["今は冬です。"],
};
const gloss = (meaning: string) =>
  '<div class="sense"><span class="pos">adj-i</span>' +
  '<span class="gloss">' +
  meaning +
  "</span></div>";
const dictionary = {
  source: "savi" as const,
  enriched: false,
  media: {},
  html:
    '<div class="reading">さむい</div>' +
    '<div class="section"><div class="section-title">Meanings</div>' +
    gloss(card.meaning) +
    gloss("uninteresting") +
    "</div>" +
    '<div class="section"><div class="section-title">Kanji</div>' +
    '<div class="kanji-block"><span class="kanji-char">寒</span>' +
    '<span class="kanji-meaning">cold</span></div></div>' +
    '<div class="section"><div class="section-title">読み方</div>' +
    '<div class="furigana"><ruby>冬<rt>ふゆ</rt></ruby>は' +
    '<span class="furigana-target"><ruby>寒<rt>さむ</rt></ruby>い</span>' +
    "のでちょっぴり<ruby>辛<rt>つら</rt></ruby>いです。</div></div>",
};
async function answer(fail = false) {
  const load = vi.spyOn(cards, "loadReviewCard");
  if (fail) load.mockRejectedValue(new Error("offline"));
  else load.mockResolvedValue(dictionary);
  mocks.fetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      tokens: ["冬は", "寒い", "のでちょっぴり辛いです。"].map((text) => ({
        text,
      })),
    }),
  });
  const translate = vi.spyOn(api, "translate");
  setup([card]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
  await screen.findByText("Sentence example");
  return translate;
}
const details = () => {
  fireEvent.click(screen.getByRole("button", { name: "Card details" }));
  return within(screen.getByRole("dialog", { name: "Card details" }));
};

it("keeps the line and rating controls when study fails", async () => {
  await answer(true);
  expect(screen.getByRole("button", { name: "I remembered it" })).toBeTruthy();
  expect(screen.getByText(card.meaning)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Look up 寒い" })).toBeTruthy();
});

it("requests the original clip from the sheet", async () => {
  await answer();
  const panel = details();
  const play = vi.fn();
  class Clip extends EventTarget {
    currentTime = 0;
    load() {
      this.dispatchEvent(new Event("loadedmetadata"));
    }
    pause() {}
    async play() {
      play(this.currentTime);
      this.dispatchEvent(new Event("playing"));
    }
  }
  vi.stubGlobal("Audio", Clip);
  const speak = vi.spyOn(speech, "speak");
  mocks.reviewAudio.mockClear();
  mocks.reviewAudio.mockResolvedValue({
    url: "original",
    startMs: 1200,
    endMs: 5400,
  });
  fireEvent.click(panel.getByRole("button", { name: "Play sentence" }));
  expect(mocks.reviewAudio).toHaveBeenCalledWith(
    expect.objectContaining({
      lineText: card.lineText,
      episodeId: card.episodeId,
    }),
  );
  await panel.findByRole("button", { name: "Pause sentence" });
  expect(play).toHaveBeenCalledWith(1.2);
  expect(speak).not.toHaveBeenCalled();
});

it("uses the reading when reveal playback starts before details", async () => {
  const speak = vi.spyOn(speech, "speak").mockImplementation(() => {});
  vi.spyOn(speech, "speechAvailable").mockReturnValue(true);
  mocks.reviewAudio.mockResolvedValue(null);
  localStorage.setItem("soak.playAfterReveal", "on");
  try {
    await answer();
    await waitFor(() =>
      expect(speak.mock.calls.at(-1)?.[0]).toBe(
        "ふゆはさむいのでちょっぴりつらいです。",
      ),
    );
  } finally {
    localStorage.removeItem("soak.playAfterReveal");
  }
});

it("shares the translation of the highlighted line", async () => {
  const translate = await answer();
  await screen.findByText("さむい");
  expect(screen.getAllByText(card.meaning)).toHaveLength(1);
  const focus = screen.getByRole("button", { name: "Look up 寒い" });
  expect(focus.hasAttribute("data-focus")).toBe(true);
  expect(focus.closest(".study-passage")?.textContent).toContain(
    "Sentence example",
  );
  expect(screen.getByText("寒")).toBeTruthy();
  const panel = details();
  expect(panel.getByText("Sentence example")).toBeTruthy();
  expect(panel.getByText("uninteresting")).toBeTruthy();
  expect(translate).toHaveBeenCalledTimes(1);
  expect(translate).toHaveBeenCalledWith(
    card.lineText,
    "en",
    "ja",
    "今は冬です。\n" + card.lineText,
    "sentence",
  );
});

it("opens saved details when rich data is unavailable", async () => {
  await answer(true);
  const panel = details();
  expect(panel.getByText("Sentence example")).toBeTruthy();
  expect(panel.getByRole("button", { name: "Retry details" })).toBeTruthy();
  expect(panel.getByRole("button", { name: "Ask a follow-up" })).toBeTruthy();
});

it("uses sentence readings for the device voice", async () => {
  const parts = cards.splitCardSections(dictionary.html);
  expect(spokenLine(card.lineText, parts.furigana)).toBe(
    "ふゆはさむいのでちょっぴりつらいです。",
  );
  await answer();
  const speak = vi.spyOn(speech, "speak").mockImplementation(() => {});
  vi.spyOn(speech, "speechAvailable").mockReturnValue(true);
  mocks.reviewAudio.mockResolvedValue(null);
  const panel = details();
  fireEvent.click(panel.getByRole("button", { name: "Play word" }));
  expect(speak.mock.calls.at(-1)?.[0]).toBe("さむい");
  fireEvent.click(panel.getByRole("button", { name: "Play sentence" }));
  await waitFor(() =>
    expect(speak.mock.calls.at(-1)?.[0]).toBe(
      "ふゆはさむいのでちょっぴりつらいです。",
    ),
  );
  expect(spokenLine("辛いカレーです。", parts.furigana)).toBeUndefined();
});

it("can speak offline even if the dictionary never responds", async () => {
  vi.useFakeTimers();
  const load = vi.spyOn(cards, "loadReviewCard");
  try {
    load.mockReturnValue(new Promise(() => {}));
    const ready = vi.fn();
    void episodeSpeech(card).then(ready);
    await vi.advanceTimersByTimeAsync(750);
    expect(load).toHaveBeenCalledWith(card);
    expect(ready).toHaveBeenCalledExactlyOnceWith(card.lineText);
  } finally {
    load.mockRestore();
    vi.useRealTimers();
  }
});
