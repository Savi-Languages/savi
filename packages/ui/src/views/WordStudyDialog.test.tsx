// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  configure,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import WordStudyDialog from "./WordStudyDialog";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import { api } from "../lib/instances";
vi.mock("../lib/studyProgress", () => ({
  useStudyProgress: () => ({ checking: false, status: () => ({}) }),
}));
import {
  episodeWordReviewItem,
  episodeWordStudy,
} from "../lib/episodeWordStudy";
import type { LibraryEpisode } from "../lib/driveLibrary";

configure({ asyncUtilTimeout: 10_000 });

const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  known: vi.fn(),
  dict: vi.fn(),
  longest: vi.fn(),
  lookup: vi.fn(),
  export: vi.fn(),
  clip: vi.fn(),
}));
vi.mock("../lib/readingStudy", async (original) => ({
  ...(await original<object>()),
  saveReadingTarget: mocks.save,
  markReadingKnown: mocks.known,
  readingStudyApi: () => ({ getDict: mocks.dict }),
}));
vi.mock("../lib/offlineReadingDictionary", () => ({
  offlineReadingDictionary: { longest: mocks.longest, lookup: mocks.lookup },
}));
vi.mock("../lib/readingAnkiExport", () => ({
  exportReadingAnki: mocks.export,
}));
vi.mock("../lib/ankiFileExport", () => ({ hasAnkiFileExport: () => true }));
vi.mock("../lib/readingLocalTools", () => ({ readingClip: mocks.clip }));
vi.mock("./ReadingOfflineDictionary", () => ({ default: () => null }));
vi.mock("./ReviewCardDetails", () => ({
  default: () => <section>Kanji and mnemonics</section>,
}));
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: {
    configurable: true,
    value: function () {
      this.open = true;
    },
  },
  close: {
    configurable: true,
    value: function () {
      this.open = false;
    },
  },
});
const episode = {
  id: "episode-2",
  title: "Episode 2",
  show: "Show",
  lang: "ja",
} as LibraryEpisode;
const lines = [
  {
    index: 0,
    text: "雨です。",
    startMs: 2000,
    endMs: 5000,
    sourceStartMs: 2000,
  },
];
const study = episodeWordStudy(
  episode,
  "ja",
  lines,
  { lines, positions: [0], startMs: 2000, endMs: 5000 },
  new Map([
    [0, [{ text: "雨", lemma: "雨", reading: "あめ" }, { text: "です。" }]],
  ]),
  0,
  0,
);
function mount(
  sentenceTranslation = false,
  cachedTranslation?: string,
  overrides?: Partial<ComponentProps<typeof WordStudyDialog>>,
) {
  const cache = new Map<string, unknown>();
  const repository = new ReadingRepository(readingAccountScope(), {
    get: async <T,>(key: string) => cache.get(key) as T | undefined,
    put: async (key, value) => {
      cache.set(key, value);
    },
    all: async () => [],
  });
  if (cachedTranslation)
    cache.set(`account:${repository.scope}:reading-study-v1:translations`, [
      {
        key: JSON.stringify(["ja", "en", "雨です。"]),
        value: cachedTranslation,
      },
    ]);
  const props = {
    item: episodeWordReviewItem(episode, study.doc, study.index, study.token),
    sentence: study.doc.sentences[study.index],
    passages: study.doc.sentences,
    selection: { index: study.index, token: study.token },
    tokens: study.tokens,
    repository,
    bookmarked: false,
    onBookmark: vi.fn(),
    onSelect: vi.fn(),
    onClose: vi.fn(),
    onSaved: vi.fn(),
    onMarkedKnown: vi.fn(),
    onPreferences: vi.fn(),
    preferences: {
      mode: "read" as const,
      furigana: true,
      wordColor: true,
      sentenceTranslation,
      night: false,
      readSize: 20,
      listenSize: 18,
      rate: 1,
      intensive: false,
      showAnkiExport: true,
      ankiDeck: "savi",
      cardType: "sentence" as const,
    },
    playClip: vi.fn().mockResolvedValue(undefined),
    loadAudio: vi.fn().mockResolvedValue(new Blob(["audio"])),
  };
  const view = render(<WordStudyDialog {...props} {...overrides} />);
  return { ...props, view };
}
let accountNumber = 0;
beforeEach(() => {
  vi.clearAllMocks();
  api.setToken("dev:word-study-qa-" + ++accountNumber);
  mocks.longest.mockResolvedValue(null);
  mocks.lookup.mockResolvedValue(null);
  mocks.dict.mockResolvedValue({
    entries: [
      {
        kanji: ["雨"],
        readings: ["あめ"],
        senses: [{ pos: ["CommonNoun"], glosses: ["rain"] }],
      },
    ],
  });
  mocks.save.mockResolvedValue({});
  mocks.known.mockResolvedValue({});
  mocks.clip.mockResolvedValue("audio-base64");
  mocks.export.mockResolvedValue("Anki deck prepared.");
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
it(
  "translates the entire sentence " + "independently of the transcript toggle",
  async () => {
    const translate = vi
      .spyOn(api, "translate")
      .mockResolvedValue({ text: "It is raining.", provider: "llm:qa" });
    mount(true);
    await screen.findByText("It is raining.");
    expect(translate).toHaveBeenCalledExactlyOnceWith(
      "雨です。",
      "en",
      "ja",
      undefined,
      "sentence",
    );
    expect(screen.getByLabelText("Sentence translation")).toBeTruthy();
  },
);
it("reuses a cached sentence translation without an AI request", async () => {
  const translate = vi.spyOn(api, "translate");
  mount(true, "Cached rain sentence.");
  await screen.findByText("Cached rain sentence.");
  expect(translate).not.toHaveBeenCalled();
});
it.each(["failure", "empty"])(
  "shows a recoverable sentence translation %s without hiding the dictionary",
  async (failure) => {
    const translate = vi.spyOn(api, "translate");
    if (failure === "failure")
      translate.mockRejectedValueOnce(Error("private provider detail"));
    else translate.mockResolvedValueOnce({ text: "  ", provider: "llm:qa" });
    translate.mockResolvedValue({ text: "It is raining.", provider: "llm:qa" });
    mount(true);
    await screen.findByText(
      "Sentence translation unavailable. Check your connection and retry.",
    );
    expect(screen.getByText("rain")).toBeTruthy();
    expect(screen.queryByText("private provider detail")).toBeNull();
    expect(translate).toHaveBeenCalledTimes(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Retry sentence translation" }),
    );
    await screen.findByText("It is raining.");
    expect(translate).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByRole("button", { name: "Retry sentence translation" }),
    ).toBeNull();
  },
);
it(
  "shows loading and ignores a translation that arrives after the " +
    "preference is disabled",
  async () => {
    let resolve!: (result: { text: string; provider: string }) => void;
    vi.spyOn(api, "translate").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const { view, ...props } = mount(true);
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    expect(screen.getByText("Translating sentence…")).toBeTruthy();
    view.rerender(
      <WordStudyDialog
        {...props}
        preferences={{ ...props.preferences, sentenceTranslation: false }}
      />,
    );
    await act(async () =>
      resolve({ text: "Stale translation", provider: "llm:qa" }),
    );
    expect(screen.queryByText("Stale translation")).toBeNull();
    expect(screen.queryByText("Translating sentence…")).toBeNull();
  },
);
it.each(["dev:other-user", ""])(
  "never displays or saves a late translation after the account changes to %s",
  async (account) => {
    let resolve!: (result: { text: string; provider: string }) => void;
    vi.spyOn(api, "translate").mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const props = mount(true);
    const put = vi.spyOn(props.repository.cache, "put");
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    put.mockClear();
    api.setToken(account);
    await act(async () =>
      resolve({ text: "Old account translation", provider: "llm:qa" }),
    );
    expect(screen.queryByText("Old account translation")).toBeNull();
    expect(put).not.toHaveBeenCalled();
  },
);
it(
  "does not request or show a sentence " +
    "translation when explicitly disabled",
  async () => {
    const translate = vi.spyOn(api, "translate");
    mount(false, "Cached rain sentence.");
    await screen.findByText("rain");
    expect(screen.queryByLabelText("Sentence translation")).toBeNull();
    expect(translate).not.toHaveBeenCalled();
  },
);
it(
  "offers the same dictionary, save, learn, known, and sentence playback " +
    "actions for an episode",
  async () => {
    const props = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Save word"));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenCalledWith(
        expect.objectContaining({
          episodeId: episode.id,
          lineStartMs: 2000,
          lineEndMs: 5000,
          focus: "雨",
        }),
        false,
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("Learn this word").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByText("Learn this word"));
    await waitFor(() =>
      expect(mocks.save).toHaveBeenLastCalledWith(
        expect.objectContaining({ episodeId: episode.id }),
        true,
      ),
    );
    await waitFor(() =>
      expect(
        screen.getByLabelText("Play sentence").hasAttribute("disabled"),
      ).toBe(false),
    );
    fireEvent.click(screen.getByLabelText("Play sentence"));
    await waitFor(() =>
      expect(props.playClip).toHaveBeenCalledWith(2000, 5000),
    );
    expect(screen.queryByText("Play word")).toBeNull();
    await waitFor(() =>
      expect(screen.getByText("Mark as known").hasAttribute("disabled")).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByText("Mark as known"));
    await waitFor(() => expect(props.onMarkedKnown).toHaveBeenCalledWith("雨"));
    expect(mocks.known).toHaveBeenCalledWith(
      expect.objectContaining({ episodeId: episode.id }),
    );
  },
);
it(
  "uses original episode audio and real identity for Anki, without opening " +
    "a fictional book",
  async () => {
    const props = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Create Anki deck file"));
    await waitFor(() =>
      expect(mocks.export).toHaveBeenCalledWith(
        expect.objectContaining({
          item: expect.objectContaining({ episodeId: episode.id }),
          audioBase64: "audio-base64",
          sourceTitle: "Episode 2",
        }),
      ),
    );
    expect(props.loadAudio).toHaveBeenCalledOnce();
    expect(mocks.clip).toHaveBeenCalledWith(expect.any(Blob), 2000, 5000);
  },
);
it("exports the timed word when the player arrives after opening", async () => {
  const selection = {
    index: study.index,
    token: { ...study.token, startMs: 2000, endMs: 3000 },
  };
  const { view, ...props } = mount(false, undefined, {
    playClip: undefined,
    selection,
  });
  const preferences = { ...props.preferences, cardType: "word" as const };
  const renderDialog = (playClip: typeof props.playClip | undefined) =>
    view.rerender(
      <WordStudyDialog
        {...props}
        playClip={playClip}
        selection={selection}
        preferences={preferences}
      />,
    );
  renderDialog(undefined);
  await screen.findByText("rain");
  fireEvent.click(screen.getByText("Export to Anki"));
  const audio = screen.getByLabelText<HTMLInputElement>(
    "Original word audio on the back",
  );
  expect(audio.disabled).toBe(true);
  expect(audio.checked).toBe(false);

  renderDialog(props.playClip);
  expect(audio.disabled).toBe(false);
  expect(audio.checked).toBe(true);
  fireEvent.click(screen.getByText("Create Anki deck file"));
  await waitFor(() =>
    expect(mocks.export).toHaveBeenCalledWith(
      expect.objectContaining({ audioBase64: "audio-base64" }),
    ),
  );
  expect(mocks.clip).toHaveBeenCalledExactlyOnceWith(
    expect.any(Blob),
    2000,
    3000,
  );
});
const audioSources = ["player", "timing"] as const;

function withoutAudioSource(source: (typeof audioSources)[number]) {
  if (source === "player") return { playClip: undefined };
  return {
    sentence: {
      ...study.doc.sentences[0],
      startMs: undefined,
      endMs: undefined,
    },
  };
}

it.each(audioSources)(
  "exports text only if %s becomes unavailable before export",
  async (source) => {
    const { view, ...props } = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Export to Anki"));
    const audio = screen.getByLabelText<HTMLInputElement>(
      "Original sentence audio on the back",
    );
    expect(audio.checked).toBe(true);

    view.rerender(
      <WordStudyDialog {...props} {...withoutAudioSource(source)} />,
    );
    expect(audio.disabled).toBe(true);
    expect(audio.checked).toBe(false);
    fireEvent.click(screen.getByText("Create Anki deck file"));
    await waitFor(() =>
      expect(mocks.export).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ audioBase64: undefined }),
      ),
    );
    expect(props.loadAudio).not.toHaveBeenCalled();
    expect(mocks.clip).not.toHaveBeenCalled();
  },
);
it.each(audioSources)(
  "keeps audio disabled by choice when %s returns",
  async (source) => {
    const { view, ...props } = mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Export to Anki"));
    const audio = screen.getByLabelText<HTMLInputElement>(
      "Original sentence audio on the back",
    );
    fireEvent.click(audio);
    expect(audio.checked).toBe(false);

    view.rerender(
      <WordStudyDialog {...props} {...withoutAudioSource(source)} />,
    );
    expect(audio.disabled).toBe(true);

    view.rerender(<WordStudyDialog {...props} />);
    expect(audio.disabled).toBe(false);
    expect(audio.checked).toBe(false);
    fireEvent.click(screen.getByText("Create Anki deck file"));
    await waitFor(() =>
      expect(mocks.export).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ audioBase64: undefined }),
      ),
    );
    expect(props.loadAudio).not.toHaveBeenCalled();
    expect(mocks.clip).not.toHaveBeenCalled();
  },
);
it("blocks stale-account study actions", async () => {
  mount();
  await screen.findByText("rain");
  api.setToken("dev:different-account");
  fireEvent.click(screen.getByText("Learn this word"));
  await screen.findByText("Account changed. Reopen this word.");
  expect(mocks.save).not.toHaveBeenCalled();
});
it("uses the offline dictionary without waiting for the cloud", async () => {
  mocks.lookup.mockResolvedValue({
    entries: [
      {
        kanji: [],
        readings: ["あめ"],
        senses: [{ pos: [], glosses: ["offline rain"] }],
      },
    ],
  });
  mount();
  await screen.findByText("offline rain");
  expect(mocks.dict).not.toHaveBeenCalled();
});
it(
  "keeps a failed audio export visible " + "and does not export a silent card",
  async () => {
    mocks.clip.mockRejectedValue(Error("Audio could not be decoded."));
    mount();
    await screen.findByText("rain");
    fireEvent.click(screen.getByText("Create Anki deck file"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Audio could not be decoded.");
    expect(mocks.export).not.toHaveBeenCalled();
  },
);

it("keeps a selected word separate from the cached sentence", async () => {
  const translate = vi
    .spyOn(api, "translate")
    .mockResolvedValue({ text: "Rainfall", provider: "llm:qa" });
  mount(false, "Cached rain sentence.");
  const reveal = await screen.findByRole("button", {
    name: "Show translation",
  });
  fireEvent.click(
    screen.getByRole("button", { name: "Translate selected word or phrase" }),
  );
  await screen.findByText("Rainfall");
  expect(translate).toHaveBeenCalledExactlyOnceWith(
    "雨",
    "en",
    "ja",
    "雨です。",
  );
  expect(screen.queryByLabelText("Sentence translation")).toBeNull();
  fireEvent.click(reveal);
  expect(await screen.findByText("Cached rain sentence.")).toBeTruthy();
  expect(screen.getByText("Rainfall")).toBeTruthy();
});

it.each(["Translate selected word or phrase", "Show translation"])(
  "discards a late manual %s response after an account change",
  async (label) => {
    let finish!: (result: { text: string; provider: string }) => void;
    const translate = vi.spyOn(api, "translate").mockImplementation(
      () =>
        new Promise((done) => {
          finish = done;
        }),
    );
    const props = mount(false);
    await screen.findByText("rain");
    fireEvent.click(screen.getByRole("button", { name: label }));
    await waitFor(() => expect(translate).toHaveBeenCalledTimes(1));
    const put = vi.spyOn(props.repository.cache, "put");
    api.setToken("dev:another-account");
    await act(async () =>
      finish({ text: "Private translation", provider: "llm:qa" }),
    );
    expect(screen.queryByText("Private translation")).toBeNull();
    expect(put).not.toHaveBeenCalled();
  },
);
