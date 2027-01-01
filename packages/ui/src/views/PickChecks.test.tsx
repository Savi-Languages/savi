// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { api } from "../lib/instances";
import { nextPickPair } from "../lib/pickChecks";
import { buildEpisodeReading } from "../lib/episodeReading";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { learnerKey } from "../lib/localEvidence";
import { useReadingSummaries } from "../lib/useReadingSummaries";
import { useAppLang } from "../lib/appLang";
import { emptyReadingProgress, type ReadingSummary } from "../lib/reading";
import {
  readingAccountScope,
  ReadingRepository,
} from "../lib/readingRepository";
import * as recall from "../lib/episodeRecall";
import DiscoverPage from "./DiscoverPage";

vi.mock("../lib/useReadingSummaries", () => ({
  useReadingSummaries: vi.fn(),
}));
vi.mock("../lib/appLang", async (original) => ({
  ...(await original<typeof import("../lib/appLang")>()),
  useAppLang: vi.fn(),
}));
vi.mock("./MediaPage", () => ({ default: () => null }));

function book(id: string, title: string): ReadingSummary {
  return {
    id,
    title,
    author: "Tester",
    lang: "en",
    version: 1,
    updatedAtMs: 1,
    sentenceCount: 1,
    durationMs: null,
    progress: emptyReadingProgress(),
  };
}
const a = book("a", "Birds");
const b = book("b", "Trees");
it("finds two eligible alternatives when the first title ties both", () => {
  const c = book("c", "Rivers");
  const scores = new Map([
    ["a", { familiar: 80, score: 2 }],
    ["b", { familiar: 80, score: 2.2 }],
    ["c", { familiar: 60, score: 2 }],
  ]);
  for (const rows of [
    [a, b, c],
    [a, c, b],
  ]) {
    const pair = nextPickPair(rows, scores, []);
    expect([pair?.first.id, pair?.second.id].sort()).toEqual(["b", "c"]);
  }
  expect(nextPickPair([a, b], scores, [])).toBeUndefined();
  expect(nextPickPair([a, c], scores, [])).toBeUndefined();
});
function library(...books: ReadingSummary[]) {
  vi.mocked(useReadingSummaries).mockReturnValue({ books, error: false });
}
const finished = (row: ReadingSummary, at = 200) => ({
  ...row,
  progress: { ...row.progress, lastReadAtMs: at, finished: true },
});
const copies = (row: ReadingSummary) => ({
  ...row,
  sentences: [{ text: row === a ? "rain bird" : "rain" }],
});
let time: number;
beforeEach(() => {
  time = 100;
  api.setToken("dev:birder");
  vi.spyOn(Date, "now").mockImplementation(() => time);
  vi.stubGlobal("crypto", webcrypto);
  vi.mocked(useAppLang).mockReturnValue("en");
  vi.spyOn(api, "wordsBuckets").mockResolvedValue({
    buckets: { rain: "known", bird: "new" },
  });
  vi.spyOn(
    ReadingRepository.prototype,
    "recommendationSample",
  ).mockImplementation(async (id) => ({
    words: new Set(id === "a" ? ["rain", "bird"] : ["rain"]),
    speed: 0,
  }));
  vi.spyOn(ReadingRepository.prototype, "cachedDocument").mockImplementation(
    async (id) => copies(id === "a" ? a : b),
  );
  localStorage.setItem(
    "soak.picks." + readingAccountScope() + ".en",
    JSON.stringify({ difficulty: "Challenging" }),
  );
  library(a, b);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  api.setToken("");
  localStorage.clear();
});

async function open() {
  cleanup();
  render(<DiscoverPage picks />);
  fireEvent.click(screen.getByRole("button", { name: "Check my picks" }));
  return within(screen.getByRole("dialog", { name: "Check my picks" }));
}
async function start() {
  const ui = await open();
  fireEvent.click(await ui.findByRole("button", { name: "Track this pair" }));
  await ui.findByText("Recommended first · Birds");
  expect(ui.getByText("Coverage first · Trees")).toBeTruthy();
  time = 300;
  return ui;
}
function knownKey() {
  return Object.keys(localStorage).find((k) => k.includes("picks.checks"))!;
}

it("freezes both orders and counts a later rating only once", async () => {
  const ui = await start();
  expect(ui.queryByText("Just right")).toBeNull();
  expect(ui.queryByText("Track this pair")).toBeNull();
  expect(localStorage.getItem(knownKey())).not.toMatch(/rain|Birds|Trees/);
  library(finished(a), finished(b, 400));
  vi.mocked(api.wordsBuckets).mockResolvedValue({ buckets: {} });
  const later = await open();
  const rate = await later.findByRole("group", { name: "Rate Birds" });
  expect(later.queryByRole("group", { name: "Rate Trees" })).toBeNull();
  fireEvent.click(within(rate).getByText("Just right"));
  await later.findByText("Your rating · Just right");
  expect(later.getAllByText(/0 of 1 pair with both results/)).toHaveLength(2);
  library(finished(a), finished(b));
  const both = await open();
  fireEvent.click(await both.findByText("Too easy"));
  await both.findByText("Recommended had fewer misses.");
  expect(both.getByText(/Recommended 0 · Coverage 1/)).toBeTruthy();
  expect(both.getByText(/0 of 1 pair with both results/)).toBeTruthy();
  const again = await open();
  await again.findByText("Recommended first · Birds");
  expect(again.getByText("Your rating · Too easy")).toBeTruthy();
  expect(again.queryByText("Too hard")).toBeNull();
  fireEvent.click(again.getByText("Clear checks"));
  fireEvent.click(await again.findByText("Confirm clear"));
  await again.findByText(/Two measured titles/);
  expect(localStorage.getItem(knownKey())).toBeNull();
});

it("reports listening from actual Recall sessions separately", async () => {
  const episodes = await Promise.all(
    [a, b].map(async (row) => {
      const ep = {
        id: row.id,
        lang: "en",
        title: row.title,
        source: "daemon",
      } as LibraryEpisode;
      const sidecar = {
        title: row.title,
        lang: "en",
        source: "local",
        spans: [],
        lines: [
          {
            index: 5,
            startMs: 100,
            endMs: 1200,
            sourceStartMs: 100,
            text: row === a ? "Rain bird" : "Rain",
          },
        ],
      };
      const doc = await buildEpisodeReading(ep, sidecar, null, null);
      return { doc, sidecar, ep, key: await recall.recallKey(ep, sidecar) };
    }),
  );
  library(...episodes.map(({ doc }) => ({ ...a, ...doc })));
  vi.mocked(ReadingRepository.prototype.cachedDocument).mockImplementation(
    async (id) => episodes.find((e) => e.doc.id === id)?.doc,
  );
  vi.mocked(
    ReadingRepository.prototype.recommendationSample,
  ).mockImplementation(async (id) => ({
    speed: 0,
    words: new Set(id === episodes[0].doc.id ? ["rain", "bird"] : ["rain"]),
  }));
  const post = vi.spyOn(api, "postJson");
  await start();
  for (const { ep, key, sidecar } of episodes) {
    const session = recall.recallSession(
      learnerKey()!,
      key,
      recall.firstView(sidecar, false, 210),
      1,
    );
    session.append(recall.nextAttempt(session.read())!.id, ep.id === b.id, 220);
    session.append(recall.nextAttempt(session.read())!.id, ep.id === a.id, 230);
  }
  const before = JSON.stringify(localStorage);
  const ui = await open();
  await ui.findByText("Recommended had more misses.");
  expect(JSON.stringify(localStorage)).toBe(before);
  expect(post).not.toHaveBeenCalled();
  expect(ui.getByText(/Recommended 1 · Coverage 0/)).toBeTruthy();
  expect(ui.getByText(/0 of 1 pair with both results/)).toBeTruthy();
});

it("excludes changed, hidden, archived and missing titles", async () => {
  await start();
  library(finished(a), { ...b, progress: { ...b.progress, archived: true } });
  const check = async () => {
    const ui = await open();
    await ui.findByText(/1 pair unavailable/);
    expect(ui.queryByText(/Recommended first/)).toBeNull();
    expect(ui.queryByText("Just right")).toBeNull();
  };
  await check();
  library(a);
  await check();
  library(a, b);
  const key = JSON.stringify([
    "soak.picks.hidden",
    readingAccountScope(),
    "en",
  ]);
  localStorage.setItem(key, '["b"]');
  await check();
  localStorage.removeItem(key);
  vi.mocked(ReadingRepository.prototype.cachedDocument).mockResolvedValueOnce({
    ...copies(a),
    sentences: [{ text: "different" }],
  });
  await check();
  vi.mocked(ReadingRepository.prototype.cachedDocument).mockResolvedValueOnce(
    undefined,
  );
  await check();
});

it("scopes predictions by account and language", async () => {
  await start();
  api.setToken("dev:second");
  const next = await open();
  await next.findByText("Track this pair");
  expect(next.queryByText(/Recommended first/)).toBeNull();
  api.setToken("dev:birder");
  vi.mocked(useAppLang).mockReturnValue("fr");
  const french = await open();
  await french.findByText(/Two measured titles/);
  expect(french.queryByText(/Recommended first/)).toBeNull();
});

it("drops a pending prediction on sign-out", async () => {
  const ui = await open();
  vi.mocked(ReadingRepository.prototype.cachedDocument).mockImplementationOnce(
    async () => {
      api.setToken("");
      return copies(a);
    },
  );
  fireEvent.click(await ui.findByText("Track this pair"));
  await ui.findByRole("alert");
  expect(knownKey()).toBeUndefined();
});

it("does not pretend a blocked save worked", async () => {
  const ui = await open();
  const button = await ui.findByText("Track this pair");
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new Error("quota");
  });
  fireEvent.click(button);
  await ui.findByRole("alert");
  expect(knownKey()).toBeUndefined();
});

it("preserves damaged or concurrently modified history", async () => {
  await start();
  const key = knownKey();
  library(finished(a), finished(b));
  const ui = await open();
  const button = (await ui.findAllByText("Too hard"))[0];
  localStorage.setItem(key, "[{}]");
  fireEvent.click(button);
  await ui.findByRole("alert");
  const again = await open();
  await again.findByRole("alert");
  expect(localStorage.getItem(key)).toBe("[{}]");
});
