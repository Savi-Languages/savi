// @vitest-environment jsdom
import { createElement } from "react";
import {
  act,
  render,
  screen,
  fireEvent,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  revoke: vi.fn(),
  server: "local",
}));
vi.mock("../lib/appLang", () => ({ useAppLang: () => "ja" }));
vi.mock("../lib/speech", async (original) => ({
  ...(await original<typeof import("../lib/speech")>()),
  speak: vi.fn(),
  stopSpeaking: vi.fn(),
}));
vi.mock("../lib/instances", () => ({
  daemonApi: { hasBaseUrl: false },
  api: {
    get baseUrl() {
      return mocks.server;
    },
    getSettings: vi.fn(async () => ({
      settings: { saviImmersionMode: { value: "listen" } },
    })),
    putSetting: async (_key: string, value: string) => ({ value }),
  },
}));
vi.mock("../lib/immersion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/immersion")>()),
  immersionLibrary: vi.fn(async () => ({
    episodes: [
      {
        id: "recording",
        title: "Episode",
        show: "Drama",
        lang: "ja",
        source: "daemon",
      },
    ],
    warnings: [],
  })),
}));
vi.mock("../lib/audioSource", () => ({
  resolveAudioUrl: vi.fn(async () => ({
    url: "http://localhost/audio",
    revoke: mocks.revoke,
  })),
  resolveSidecar: vi.fn(async () => ({
    lines: [
      {
        index: 0,
        text: "準備に手間取った",
        startMs: 0,
        endMs: 2000,
        sourceStartMs: 1000,
      },
      {
        index: 1,
        text: "先に行って",
        startMs: 2000,
        endMs: 3500,
        sourceStartMs: 3100,
      },
    ],
  })),
}));
vi.mock("../lib/watchReview", async (original) => ({
  ...(await original<typeof import("../lib/watchReview")>()),
  watchReviewRequest: mocks.request,
}));
import ImmersionStudio from "./ImmersionStudio";
import { studyProgress } from "../lib/studyProgress";
import type { WatchReviewItem } from "../lib/watchReview";
import { resolveAudioUrl, resolveSidecar } from "../lib/audioSource";
import { api } from "../lib/instances";
import { immersionLibrary } from "../lib/immersion";
import { speak, stopSpeaking } from "../lib/speech";
afterEach(() => {
  cleanup();
  mocks.server = "local:" + crypto.randomUUID();
  vi.clearAllMocks();
});
it("practices only the saved line at its edited recording time", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);
  const saved = {
    id: "saved",
    lang: "ja",
    episodeId: "recording",
    focus: "",
    lineText: "先に行って",
    lineStartMs: 3100,
    bookmarked: true,
  } as WatchReviewItem;
  const store = studyProgress();
  store.confirm(saved);
  store.confirm({ ...saved, id: "duplicate", focus: "先" });
  for (const variant of [
    { lineText: "Replaced" },
    { textTiming: "untimed" as const },
    { lang: "de" },
    { episodeId: "elsewhere" },
    { bookmarked: false },
  ])
    store.confirm({
      ...saved,
      id: crypto.randomUUID(),
      lineText: "準備に手間取った",
      lineStartMs: 1000,
      ...variant,
    });
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const picker = await screen.findByLabelText("Saved lines");
  expect(Array.from(picker.querySelectorAll("option"), (o) => o.value)).toEqual(
    ["", "1"],
  );
  expect(picker.textContent).not.toContain(saved.lineText);
  fireEvent.change(picker, { target: { value: "1" } });
  expect(picker.textContent).not.toContain(saved.lineText);
  fireEvent.click(screen.getByRole("button", { name: "Reveal dialogue" }));
  expect(picker.textContent).toContain(saved.lineText);
  fireEvent.click(screen.getByRole("button", { name: "Hide dialogue" }));
  expect(picker.textContent).not.toContain(saved.lineText);
  fireEvent.click(screen.getByRole("button", { name: "Practice this line" }));
  const original = await screen.findByRole("button", { name: "Play original" });
  const voice = screen.getByLabelText("Play sentence") as HTMLButtonElement;
  fireEvent.click(voice);
  expect(speak).toHaveBeenCalledWith(saved.lineText, "ja");
  vi.mocked(stopSpeaking).mockClear();
  expect(play).not.toHaveBeenCalled();
  const audio = view.container.querySelector("audio")!;
  Object.defineProperty(audio, "readyState", { value: 1 });
  await act(async () => {
    fireEvent.click(original);
  });
  expect(audio.currentTime).toBe(2);
  expect(stopSpeaking).toHaveBeenCalled();
  expect(voice.disabled).toBe(true);
  fireEvent.click(voice);
  expect(speak).toHaveBeenCalledOnce();
  expect(play).toHaveBeenCalledTimes(1);
  audio.currentTime = 3.65;
  fireEvent.timeUpdate(audio);
  expect(audio.currentTime).toBe(3.5);
  expect(voice.disabled).toBe(false);
  expect(mocks.request).not.toHaveBeenCalled();
  play.mockRestore();
});

it("silences speech before requesting the mic and when leaving", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const request = vi.fn(() => new Promise<MediaStream>(() => {}));
  vi.stubGlobal("MediaRecorder", class {});
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: request } });
  try {
    render(createElement(ImmersionStudio, { onBack: () => {} }));
    fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
    const voice = (await screen.findByLabelText(
      "Play sentence",
    )) as HTMLButtonElement;
    fireEvent.click(voice);
    vi.mocked(stopSpeaking).mockClear();
    fireEvent.click(screen.getByText("Record reply"));
    expect(request).toHaveBeenCalledOnce();
    expect(stopSpeaking).toHaveBeenCalledBefore(request);
    expect(voice.disabled).toBe(true);
    fireEvent.click(voice);
    expect(speak).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText("Discard"));
    expect(voice.disabled).toBe(false);
    fireEvent.click(voice);
    expect(speak).toHaveBeenCalledTimes(2);
    vi.mocked(stopSpeaking).mockClear();
    fireEvent.click(screen.getByLabelText("Back to Practice"));
    expect(stopSpeaking).toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it.each(["pagehide", "visibilitychange"])(
  "stops the spoken sentence on %s",
  async (event) => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    render(createElement(ImmersionStudio, { onBack: () => {} }));
    fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
    fireEvent.click(await screen.findByLabelText("Play sentence"));
    expect(speak).toHaveBeenCalledOnce();
    vi.mocked(stopSpeaking).mockClear();
    if (event === "pagehide") fireEvent(window, new Event(event));
    else {
      const hidden = vi.spyOn(document, "hidden", "get");
      hidden.mockReturnValue(true);
      fireEvent(document, new Event(event));
      hidden.mockRestore();
    }
    expect(stopSpeaking).toHaveBeenCalled();
  },
);

it("never autoplays another recording after the original ends", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  const library = await immersionLibrary();
  library.episodes.push({
    ...library.episodes[0],
    id: "next",
    title: "Next episode",
  });
  vi.mocked(immersionLibrary).mockResolvedValueOnce(library);
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  const button = (name: RegExp) => screen.getByRole("button", { name });
  fireEvent.click(button(/Stay with this show/));
  const toggle = await screen.findByRole("switch", {
    name: "Autoplay next episode",
  });
  fireEvent.click(toggle);
  expect((toggle as HTMLInputElement).checked).toBe(true);
  expect(button(/Next episode/)).toBeTruthy();
  fireEvent.click(button(/Back to Practice/));
  fireEvent.click(button(/Try a reply/));
  const select = await screen.findByLabelText("Recording");
  fireEvent.ended(view.container.querySelector("audio")!);
  expect((select as HTMLSelectElement).value).toBe("recording");
});

it("can rehearse two turns without a recording or cached words", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(immersionLibrary).mockResolvedValueOnce({
    episodes: [],
    warnings: [],
  });
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Two-turn practice/ }));
  fireEvent.change(await screen.findByLabelText("Word to practice"), {
    target: { value: "駅" },
  });
  fireEvent.change(screen.getByLabelText("Conversation goal"), {
    target: { value: "help" },
  });
  const click = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  click("Start conversation");
  expect(screen.getByText(/train station/i)).toBeTruthy();
  click("More challenge");
  click("I replied aloud");
  expect(screen.getByText(/alternative/i)).toBeTruthy();
  click("I replied aloud");
  expect(screen.getByText(/personal practice only/i)).toBeTruthy();
  expect(screen.queryByText("Save prompted use")).toBeNull();
  expect(mocks.request).not.toHaveBeenCalled();
});

it("keeps the dialogue and recording selection when audio fails", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(resolveAudioUrl).mockRejectedValueOnce(Error("Clip unavailable"));
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Reveal dialogue" },
      { timeout: 5000 },
    ),
  );
  expect(screen.getByText("準備に手間取った")).toBeTruthy();
  const play = screen.getByRole("button", { name: "Hear the scene" });
  expect((play as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Retry audio" }));
  await waitFor(() => expect((play as HTMLButtonElement).disabled).toBe(false));
  expect(screen.getByText("準備に手間取った")).toBeTruthy();
  expect(vi.mocked(resolveSidecar)).toHaveBeenCalledTimes(1);
  fireEvent.error(view.container.querySelector("audio")!);
  await screen.findByRole("button", { name: "Retry audio" });
  expect((play as HTMLButtonElement).disabled).toBe(true);
});

it("keeps and releases audio independently of the subtitles", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(resolveSidecar).mockRejectedValueOnce(Error("Missing subtitles"));
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const retry = await screen.findByRole("button", { name: "Retry subtitles" });
  const audio = view.container.querySelector("audio");
  expect(audio).toBeTruthy();
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "Reveal dialogue" });
  expect(view.container.querySelector("audio")).toBe(audio);
  expect(vi.mocked(resolveAudioUrl)).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(mocks.revoke).toHaveBeenCalledTimes(1);
});

it("opens recordings when preferences cannot refresh", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(api.getSettings).mockRejectedValueOnce(Error("Settings offline"));
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  expect(screen.getByRole("combobox", { name: "Recording" })).toBeTruthy();
});

it("releases audio that finishes loading after leaving practice", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  type Source = Awaited<ReturnType<typeof resolveAudioUrl>>;
  let finish!: (source: Source) => void;
  vi.mocked(resolveAudioUrl).mockImplementationOnce(
    () =>
      new Promise<Source>((resolve) => {
        finish = resolve;
      }),
  );
  const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  view.unmount();
  finish({ url: "blob:late-source", revoke: mocks.revoke });
  await waitFor(() => expect(mocks.revoke).toHaveBeenCalledTimes(1));
});

it("can retry an unreachable library without reporting it empty", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.mocked(immersionLibrary).mockResolvedValueOnce({
    episodes: [],
    warnings: ["Drive recordings are unavailable."],
  });
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const retry = await screen.findByRole("button", {
    name: "Retry recordings",
  });
  expect(screen.queryByText(/No recordings in this language/)).toBeNull();
  fireEvent.click(retry);
  await screen.findByRole("button", { name: "Reveal dialogue" });
  expect(screen.queryByText("Drive recordings are unavailable.")).toBeNull();
});

it(
  "Listen starts with text hidden, reveal is reversible, and an explicit " +
    "bookmark creates no grade",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mocks.request.mockResolvedValue({
      id: "moment",
      kind: "bookmark",
      bookmarked: true,
    });
    const view = render(createElement(ImmersionStudio, { onBack: () => {} }));
    fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
    // The first render resolves the library, settings, and audio in separate
    // effects. Allow a loaded development host to complete that async chain.
    await screen.findByRole(
      "button",
      { name: "Reveal dialogue" },
      { timeout: 5000 },
    );
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reveal dialogue" }));
    expect(screen.getByText("準備に手間取った")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide dialogue" }));
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Save this moment" }));
    await waitFor(() =>
      expect(mocks.request).toHaveBeenCalledWith(
        "",
        "POST",
        expect.objectContaining({
          kind: "bookmark",
          lineStartMs: 1000,
          lineEndMs: 3000,
        }),
      ),
    );
    expect(mocks.request).toHaveBeenCalledTimes(1);
    await screen.findByText("Moment saved. It has no review deadline.");
    expect(
      screen
        .getByRole("button", { name: "Moment saved" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    expect(
      screen.queryByText(/Moment saved. It has no review deadline./),
    ).toBeNull();
    view.unmount();
    expect(mocks.revoke).toHaveBeenCalled();
  },
);
it(
  "provider failure stays visible and " + "never fabricates scene results",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    mocks.request.mockRejectedValue(new Error("Strong AI is unavailable"));
    render(createElement(ImmersionStudio, { onBack: () => {} }));
    fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
    await screen.findByRole("button", { name: "Reveal dialogue" });
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(
      screen.getByRole("button", { name: /How did they say it/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
      target: { value: "say something took longer" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Strong AI is unavailable",
    );
    expect(screen.queryByText("準備に手間取った")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
    expect(screen.queryByRole("alert")).toBeNull();
  },
);
function situation(prompt: string, feedback = "") {
  return {
    answer: {
      sourceIds: ["scene:0"],
      explanation: "",
      prompt,
      feedback,
      alternatives: [],
    },
    model: "test",
  };
}

async function startReply() {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  mocks.request.mockResolvedValueOnce(situation("Ask for tea."));
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
  const prompt = await screen.findByRole("button", {
    name: "Give me a situation",
  });
  fireEvent.click(prompt);
  await screen.findByText("Ask for tea.");
  const reply = screen.getByRole("textbox", {
    name: "Your response",
  }) as HTMLTextAreaElement;
  fireEvent.change(reply, { target: { value: "Unsent draft" } });
  return { prompt, reply };
}

it("never sends a reply from a previous server", async () => {
  await startReply();
  mocks.server = "different-server";
  fireEvent.click(screen.getByRole("button", { name: "Get feedback" }));
  await act(async () => {});
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(screen.queryByDisplayValue("Unsent draft")).toBeNull();
});

it("ignores feedback that cites an unavailable line", async () => {
  await startReply();
  const result = situation("", "Unverified advice.");
  result.answer.sourceIds = ["scene:999"];
  mocks.request.mockResolvedValueOnce(result);
  fireEvent.click(screen.getByRole("button", { name: "Get feedback" }));
  await act(async () => {});
  expect(screen.queryByText("Unverified advice.")).toBeNull();
  expect(screen.getByDisplayValue("Unsent draft")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("subtitle");
});

it("sends the current draft only for explicit feedback", async () => {
  const { prompt, reply } = await startReply();
  mocks.request.mockResolvedValueOnce(situation("Ask for directions."));
  fireEvent.click(prompt);
  expect(mocks.request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Replace draft" }));
  await screen.findByText("Ask for directions.");
  const request = mocks.request.mock.calls[1][2];
  expect(request).toEqual(mocks.request.mock.calls[0][2]);
  expect(request).not.toHaveProperty("response");
  expect(request.intention).toContain("scene:0");
  expect(reply.value).toBe("");
  fireEvent.change(reply, { target: { value: "駅はどこですか？" } });
  mocks.request.mockResolvedValueOnce(situation("", "A polite question."));
  fireEvent.click(screen.getByRole("button", { name: "Get feedback" }));
  await screen.findByText("A polite question.");
  expect(mocks.request.mock.calls[2][2]).toMatchObject({
    task: "feedback",
    intention: "Ask for directions.",
    response: "駅はどこですか？",
    lines: request.lines,
  });
});

it("keeps the draft when replacement is cancelled or fails", async () => {
  const { prompt, reply } = await startReply();
  fireEvent.click(prompt);
  fireEvent.click(screen.getByRole("button", { name: "Keep writing" }));
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(reply.value).toBe("Unsent draft");
  mocks.request.mockResolvedValueOnce(situation("  "));
  fireEvent.click(prompt);
  fireEvent.click(screen.getByRole("button", { name: "Replace draft" }));
  await screen.findByRole("alert");
  expect(screen.getByText("Ask for tea.")).toBeTruthy();
  expect(reply.value).toBe("Unsent draft");
  expect(reply.readOnly).toBe(false);
});

it("rejects a situation too large for a feedback request", async () => {
  const { prompt, reply } = await startReply();
  mocks.request.mockResolvedValueOnce(situation("あ".repeat(700)));
  fireEvent.click(prompt);
  fireEvent.click(screen.getByRole("button", { name: "Replace draft" }));
  await act(async () => {});
  expect(reply.value).toBe("Unsent draft");
  expect(screen.getByText("Ask for tea.")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("too long");
});

it("keeps oversized replies local until they fit the byte limit", async () => {
  const { reply } = await startReply();
  const post = screen.getByRole("button", { name: "Get feedback" });
  const limit = "あ".repeat(1333) + "!";
  fireEvent.change(reply, { target: { value: limit + "!" } });
  fireEvent.click(post);
  expect(screen.getByRole("alert").textContent).toContain("too long");
  expect(mocks.request).toHaveBeenCalledTimes(1);
  expect(reply.value).toBe(limit + "!");
  fireEvent.change(reply, { target: { value: limit } });
  mocks.request.mockResolvedValueOnce(situation("", "Feedback."));
  fireEvent.click(post);
  await screen.findByText("Feedback.");
  expect(mocks.request.mock.calls[1][2].response).toBe(limit);
});

it("hides explanation-only feedback after editing a reply", async () => {
  const { reply } = await startReply();
  const guidance = situation("");
  guidance.answer.explanation = "Advice for your first reply.";
  mocks.request.mockResolvedValueOnce(guidance);
  fireEvent.click(screen.getByRole("button", { name: "Get feedback" }));
  await screen.findByText(guidance.answer.explanation);
  fireEvent.change(reply, { target: { value: "My next attempt" } });
  expect(screen.queryByText(guidance.answer.explanation)).toBeNull();
  expect(screen.getByText("Ask for tea.")).toBeTruthy();
});

it("shows search examples only under the submitted intention", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /How did they say it/ }));
  fireEvent.click(screen.getByText("Order tea"));
  let finish!: () => void;
  mocks.request.mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    const result = situation("");
    result.answer.sourceIds = ["0:0"];
    result.answer.explanation = "A tea example.";
    return result;
  });
  fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
  await waitFor(() => expect(mocks.request).toHaveBeenCalled());
  const query = screen.getByLabelText("Intention") as HTMLInputElement;
  const preset = screen.getByText("Ask for directions") as HTMLButtonElement;
  expect(query.readOnly).toBe(true);
  expect(preset.disabled).toBe(true);
  await act(async () => finish());
  expect(screen.getByText("A tea example.")).toBeTruthy();
  fireEvent.click(preset);
  expect(screen.queryByText("A tea example.")).toBeNull();
  fireEvent.change(query, { target: { value: "あ".repeat(667) } });
  fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
  expect(screen.getByRole("alert").textContent).toContain("too long");
  expect(mocks.request).toHaveBeenCalledTimes(1);
});

it("keeps the reply when viewing preferences arrive late", async () => {
  let finish!: () => void;
  vi.mocked(api.getSettings).mockImplementationOnce(async () => {
    await new Promise<void>((resolve) => {
      finish = resolve;
    });
    return {
      settings: {
        saviImmersionMode: { value: "listen", version: 1, updatedAtMs: 1 },
      },
    };
  });
  const { reply } = await startReply();
  await act(async () => finish());
  expect(screen.getByText("Ask for tea.")).toBeTruthy();
  expect(reply.value).toBe("Unsent draft");
});

it("ignores a late situation after selecting a new cue", async () => {
  const { prompt, reply } = await startReply();
  let finish!: (value: unknown) => void;
  mocks.request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  fireEvent.click(prompt);
  fireEvent.click(screen.getByRole("button", { name: "Replace draft" }));
  expect(reply.readOnly).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  fireEvent.click(screen.getByRole("button", { name: "Next moment" }));
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
  expect(screen.getByText("先に行って")).toBeTruthy();
  const fresh = screen.getByRole("textbox", { name: "Your response" });
  fireEvent.change(fresh, { target: { value: "Current draft" } });
  await act(async () => finish(situation("Outdated situation")));
  expect(screen.queryByText("Outdated situation")).toBeNull();
  expect(screen.getByDisplayValue("Current draft")).toBeTruthy();
  mocks.request.mockResolvedValueOnce(situation("", "Try again."));
  fireEvent.click(screen.getByRole("button", { name: "Get feedback" }));
  await screen.findByText("Try again.");
  expect(mocks.request.mock.calls[2][2].intention).toContain("scene:1");
});

it(
  "ignores a late search result " + "after moving to speaking practice",
  async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    let resolve!: (v: unknown) => void;
    mocks.request.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    render(createElement(ImmersionStudio, { onBack: () => {} }));
    fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
    await screen.findByRole("button", { name: "Reveal dialogue" });
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(
      screen.getByRole("button", { name: /How did they say it/ }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
      target: { value: "refuse politely" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
    fireEvent.click(screen.getByRole("button", { name: /Try a reply/ }));
    resolve({
      answer: {
        sourceIds: [],
        explanation: "Stale search explanation",
        prompt: "",
        feedback: "",
        alternatives: [],
      },
      model: "test",
    });
    await waitFor(() =>
      expect(screen.queryByText("Stale search explanation")).toBeNull(),
    );
    expect(
      (
        screen.getByRole("button", {
          name: "Give me a situation",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
  },
);

it("Explore lets the learner hide dialogue after revealing it", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole("button", { name: "Reveal dialogue" });
  fireEvent.click(
    screen.getByRole("button", { name: "Immersion preferences" }),
  );
  fireEvent.click(await screen.findByRole("radio", { name: "Explore" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Close Immersion preferences" }),
  );
  await screen.findByRole("button", { name: "Hide dialogue" });
  fireEvent.click(screen.getByRole("button", { name: "Hide dialogue" }));
  expect(screen.queryByText("準備に手間取った")).toBeNull();
  expect(screen.getByRole("button", { name: "Reveal dialogue" })).toBeTruthy();
});

it("cancels a search during dialogue collection", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await screen.findByRole(
    "button",
    { name: "Reveal dialogue" },
    {
      timeout: 6000,
    },
  );
  const subtitle = vi.mocked(resolveSidecar);
  const scene = await subtitle.mock.results[0].value;
  let finish!: (value: typeof scene) => void;
  subtitle.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /How did they say it/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Intention" }), {
    target: { value: "decline politely" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find examples" }));
  await waitFor(() => expect(subtitle).toHaveBeenCalledTimes(2));
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  await act(async () => finish(scene));
  expect(mocks.request).not.toHaveBeenCalled();
});

it("keeps late bookmark results out of a new activity", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  let finish!: () => void;
  mocks.request.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ id: "late" });
    }),
  );
  render(createElement(ImmersionStudio, { onBack: () => {} }));
  fireEvent.click(screen.getByRole("button", { name: /Listen to a moment/ }));
  const save = await screen.findByRole(
    "button",
    {
      name: "Save this moment",
    },
    { timeout: 6000 },
  );
  fireEvent.click(save);
  await waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "Back to Practice" }));
  fireEvent.click(screen.getByRole("button", { name: /How did they say it/ }));
  await act(async () => finish());
  expect(
    screen.queryByText(/Moment saved. It has no review deadline./),
  ).toBeNull();
  expect(screen.getByRole("textbox", { name: "Intention" })).toBeTruthy();
});
