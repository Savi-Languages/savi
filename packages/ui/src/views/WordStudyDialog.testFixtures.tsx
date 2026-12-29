import { cleanup, render, configure } from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import type { ComponentProps } from "react";
import WordStudyDialog from "./WordStudyDialog";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import { api } from "../lib/instances";
import {
  episodeWordReviewItem,
  episodeWordStudy,
} from "../lib/episodeWordStudy";
import type { LibraryEpisode } from "../lib/driveLibrary";

vi.mock("../lib/studyProgress", () => ({
  useStudyProgress: () => ({ checking: false, status: () => ({}) }),
}));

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
function fixture(sentenceTranslation = false, cachedTranslation?: string) {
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
  return props;
}
function mount(
  sentenceTranslation = false,
  cachedTranslation?: string,
  overrides?: Partial<ComponentProps<typeof WordStudyDialog>>,
) {
  const props = fixture(sentenceTranslation, cachedTranslation);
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

export { mount, mocks, episode, study, lines, fixture };
