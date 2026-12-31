// @vitest-environment jsdom
import {
  setup,
  enter,
  mocks,
  first,
  second,
} from "./WatchingReview.testFixtures";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import * as history from "../lib/wordHistory";
import * as speech from "../lib/speech";

it("cancels pending playback when leaving the episode", async () => {
  let resolve!: (v: unknown) => void;
  const revoke = vi.fn();
  mocks.reviewAudio.mockImplementation(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  setup([first]);
  await enter();
  fireEvent.click(screen.getByRole("button", { name: /Play episode audio/ }));
  expect(
    (
      screen.getByRole("button", {
        name: "Loading audio…",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await act(async () =>
    resolve({ url: "audio", startMs: 0, endMs: 1000, revoke }),
  );
  expect(revoke).toHaveBeenCalled();
});
it(
  "keeps preferences collapsed and preserves the selected knowledge " +
    "baseline",
  async () => {
    setup([]);
    mocks.putSetting.mockResolvedValue({ value: false });
    await screen.findByText("No saved episodes yet.");
    expect(
      screen.getByText("Review preferences").closest("details")?.open,
    ).toBe(false);
    fireEvent.click(screen.getByText("Review preferences"));
    const choice = screen.getByRole("checkbox", {
      name: /Use Anki and Soak as my complete knowledge baseline/,
    });
    await waitFor(() =>
      expect((choice as HTMLInputElement).checked).toBe(true),
    );
    fireEvent.click(choice);
    await waitFor(() =>
      expect(mocks.putSetting).toHaveBeenCalledWith(
        "saviRecordedHistoryComplete",
        false,
        expect.any(Number),
      ),
    );
  },
);

it(
  "adds selected unknown words to this episode session without losing the " +
    "current card",
  async () => {
    setup([first]);
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        tokens: [{ text: "こんにちは", lemma: "こんにちは" }],
      }),
    });
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    const added = {
      ...first,
      id: "selected",
      focus: "こんにちは",
      dueAtMs: Date.now() + 1200,
    };
    mocks.request.mockImplementation(async (path = "", method = "GET") =>
      method === "POST"
        ? { items: [added] }
        : path.endsWith("/screenshot")
          ? {}
          : { items: [first], savePausedHovers: false },
    );
    await enter();
    clock.mockReturnValue(added.dueAtMs + 100);
    fireEvent.click(screen.getByRole("button", { name: "Show answer" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Other words I don’t know" }),
    );
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "こんにちは" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Add 1 to this session" }),
    );
    await screen.findByText("Item 1 of 2");
    expect(screen.getByText("Hello")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await screen.findByRole("heading", { name: "こんにちは" });
    expect(screen.getByText("Item 2 of 2")).toBeTruthy();
  },
);

it(
  "removes known focuses from episode reviews, including duplicates, after " +
    "reopening",
  async () => {
    const duplicate = { ...second, focus: first.focus };
    const rows = [first, duplicate, { ...second, id: "third" }];
    setup(rows);
    mocks.request.mockImplementation(async (_path = "", method = "GET") => {
      if (method === "PUT") {
        rows[0] = {
          ...first,
          feedback: "already_known",
          state: "bookmark",
        } as typeof first;
        return rows[0];
      }
      return { items: rows, savePausedHovers: false };
    });
    await enter();
    fireEvent.click(
      screen.getByRole("button", { name: "I already know this" }),
    );
    await screen.findByRole("heading", { name: "Second moment" });
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    await screen.findByRole("button", {
      name: /Review Trillion Game.*Episode 10, 1 item ready/,
    });
    await enter();
    expect(screen.queryByRole("heading", { name: "First moment" })).toBeNull();
  },
);
it(
  "excludes previously known targets on initial load but retains ordinary " +
    "bookmarks",
  async () => {
    setup([
      {
        ...first,
        feedback: "already_known",
        state: "bookmark",
      } as typeof first,
      { ...second, state: "bookmark" },
    ]);
    await enter();
    expect(screen.getByRole("heading", { name: "Second moment" })).toBeTruthy();
    expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  },
);

function stubEpisodeAudio() {
  const audios: Array<{ currentTime: number; pause: () => void }> = [];
  class FakeAudio extends EventTarget {
    currentTime = 0;
    constructor() {
      super();
      audios.push(this);
    }
    load() {
      this.dispatchEvent(new Event("loadedmetadata"));
    }
    play() {
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    }
    pause() {
      this.dispatchEvent(new Event("pause"));
    }
  }
  vi.stubGlobal("Audio", FakeAudio);
  mocks.reviewAudio.mockResolvedValue({
    url: "clip",
    startMs: 4000,
    endMs: 6000,
  });
  return audios;
}

it("uses P for a word and O for its episode audio", async () => {
  stubEpisodeAudio();
  vi.spyOn(speech, "speechAvailable").mockReturnValue(true);
  vi.spyOn(speech, "voiceStatus").mockReturnValue("ready");
  const speak = vi.spyOn(speech, "speak").mockImplementation(() => {});
  setup([first]);
  await enter();
  fireEvent.keyDown(window, { key: "p" });
  expect(speak).toHaveBeenCalledWith(
    first.focus,
    first.lang,
    expect.anything(),
  );
  expect(mocks.reviewAudio).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "O" });
  await screen.findByRole("button", { name: "Pause audio" });
  expect(mocks.reviewAudio).toHaveBeenCalledOnce();
  expect(speak).toHaveBeenCalledOnce();
});

it.each(["listening", "missing voice"])(
  "uses the episode recording for P with %s",
  async (mode) => {
    stubEpisodeAudio();
    vi.spyOn(speech, "speechAvailable").mockReturnValue(true);
    vi.spyOn(speech, "voiceStatus").mockReturnValue(
      mode === "listening" ? "ready" : "missing",
    );
    const speak = vi.spyOn(speech, "speak").mockImplementation(() => {});
    const item =
      mode === "listening" ? { ...first, learningKind: "listening" } : first;
    setup([item]);
    await enter();
    fireEvent.keyDown(window, { key: "P" });
    await screen.findByRole("button", { name: "Pause audio" });
    expect(speak).not.toHaveBeenCalled();
    expect(mocks.reviewAudio).toHaveBeenCalledOnce();
  },
);

it.each([
  ["heard", true, false],
  ["heard and corrected", true, true],
  ["skipped and corrected", false, true],
] as const)(
  "records one final grade for a %s prompt",
  async (_, heard, undo) => {
    const record = vi.spyOn(history, "recordLineCheck").mockResolvedValue();
    stubEpisodeAudio();
    const card = { ...first, learningKind: "listening" };
    setup([card]);
    await enter();
    const key = (key: string) => fireEvent.keyDown(window, { key });
    if (heard) {
      key("s");
      await screen.findByRole("button", { name: "Pause audio" });
    }
    key("Enter");
    await screen.findByRole("button", { name: /I remembered it/ });
    if (undo) {
      key("1");
      await screen.findByRole("heading", { name: "Session complete" });
      key("ArrowLeft");
      await screen.findByRole("button", { name: /I remembered it/ });
      expect(record).not.toHaveBeenCalled();
      // Hearing an answer cannot turn a skipped prompt into a listening check.
      if (!heard) {
        key("s");
        await screen.findByRole("button", { name: "Pause audio" });
      }
    }
    key("3");
    await screen.findByRole("heading", { name: "Session complete" });
    fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
    await screen.findByRole("button", { name: "Back to shows" });
    const puts = mocks.request.mock.calls.filter((call) => call[1] === "PUT");
    expect(puts).toHaveLength(1);
    expect(puts[0][2].rating).toBe("good");
    expect(record).toHaveBeenCalledTimes(heard ? 1 : 0);
    if (heard) {
      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ id: card.id }),
        puts[0][2].actionId,
        expect.any(Number),
        "listening",
        3,
      );
    }
  },
);

it("keeps prompt history on its own card after mid-set undo", async () => {
  const record = vi.spyOn(history, "recordLineCheck").mockResolvedValue();
  stubEpisodeAudio();
  setup([first, second].map((row) => ({ ...row, learningKind: "listening" })));
  await enter();
  const key = (key: string) => fireEvent.keyDown(window, { key });
  const see = (text: string) => screen.findByText(text);
  key("s");
  await screen.findByRole("button", { name: "Pause audio" });
  key("Enter");
  key("3");
  await see("Item 2 of 2");
  fireEvent.click(screen.getByRole("button", { name: "Undo last rating" }));
  await screen.findByRole("button", { name: /I remembered it/ });
  expect(record).not.toHaveBeenCalled();
  key("1");
  await see("Item 2 of 2");
  key("Enter");
  key("3");
  await screen.findByRole("heading", { name: "Session complete" });
  fireEvent.click(screen.getByRole("button", { name: "Back to episodes" }));
  await screen.findByRole("button", { name: "Back to shows" });
  const puts = mocks.request.mock.calls.filter((call) => call[1] === "PUT");
  expect(puts.map((call) => call[2].rating)).toEqual(["again", "good"]);
  expect(record).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: first.id }),
    puts[0][2].actionId,
    expect.any(Number),
    "listening",
    1,
  );
});

it(
  "S replays current card audio from " + "its start even while playing",
  async () => {
    const audios = stubEpisodeAudio();
    setup([first]);
    await enter();
    fireEvent.keyDown(window, { key: "s" });
    expect(mocks.reviewAudio).toHaveBeenCalledOnce();
    await waitFor(() => expect(audios).toHaveLength(1));
    expect(audios[0].currentTime).toBe(4);
    audios[0].currentTime = 5;
    // S is ignored while audio is loading. The Audio exists before React
    // commits "playing", so pressing S on that alone can lose the press.
    await screen.findByRole("button", { name: "Pause audio" });
    fireEvent.keyDown(window, { key: "s" });
    await waitFor(() => expect(audios).toHaveLength(2));
    expect(audios[1].currentTime).toBe(4);
    expect(screen.getByText("Item 1 of 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
  },
);
it("keeps the source time through play, pause, resume and end", async () => {
  const audios: Array<{ currentTime: number; pause: () => void }> = [];
  class FakeAudio extends EventTarget {
    currentTime = 0;
    constructor() {
      super();
      audios.push(this);
    }
    load() {
      this.dispatchEvent(new Event("loadedmetadata"));
    }
    play() {
      this.dispatchEvent(new Event("playing"));
      return Promise.resolve();
    }
    pause() {
      this.dispatchEvent(new Event("pause"));
    }
  }
  vi.stubGlobal("Audio", FakeAudio);
  mocks.reviewAudio.mockResolvedValue({
    url: "clip",
    startMs: 4000,
    endMs: 6000,
  });
  setup([{ ...first, lineStartMs: 247000, lineEndMs: 249000 }]);
  await enter();
  const stamp = screen.getByText("Episode line at 4:07");
  fireEvent.click(screen.getByRole("button", { name: /Play episode audio/ }));
  expect(stamp.isConnected).toBe(true);
  await waitFor(() => expect(audios).toHaveLength(1));
  expect(audios[0].currentTime).toBe(4);
  audios[0].currentTime = 5;
  fireEvent.click(await screen.findByRole("button", { name: "Pause audio" }));
  fireEvent.click(await screen.findByRole("button", { name: /Resume audio/ }));
  await screen.findByRole("button", { name: "Pause audio" });
  expect(stamp.isConnected).toBe(true);
  expect(audios).toHaveLength(1);
  expect(audios[0].currentTime).toBe(5);
  await act(async () => {
    audios[0].currentTime = 6;
    (audios[0] as unknown as EventTarget).dispatchEvent(
      new Event("timeupdate"),
    );
  });
  await screen.findByRole("button", { name: /Play episode audio/ });
  expect(stamp.isConnected).toBe(true);
  expect(
    screen.queryByRole("button", { name: "Replay from start" }),
  ).toBeNull();
  expect(screen.getByText("Item 1 of 1")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Show answer" })).toBeTruthy();
});
