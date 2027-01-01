// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import TwoTurnPractice from "./TwoTurnPractice";
import { historyCache } from "../../lib/wordHistory";
import type { ReadingCache } from "../../lib/readingRepository";

const data = vi.hoisted(() => {
  const rows = new Map<string, unknown>();
  return {
    rows,
    scope: "one",
    cache: {
      get: async (key: string) => rows.get(key),
      put: async (key: string, row: unknown) => {
        rows.set(key, row);
      },
      all: async () => [],
    },
  };
});
vi.mock("../../lib/readingRepository", () => ({
  ReadingRepository: class {
    scope = data.scope;
    cache = data.cache;
  },
  readingAccountScope: () => data.scope,
  withReadingLock: (_key: string, fn: () => Promise<unknown>) => fn(),
}));
vi.mock("../../lib/instances", () => ({ daemonApi: { hasBaseUrl: false } }));
vi.mock("../../lib/recordingSources", () => ({ recordingSources: vi.fn() }));
vi.mock("../../lib/chat/mic", () => ({
  startRecording: vi.fn(async () => {
    throw Error("Denied");
  }),
}));

const day = 86_400_000;
const now = 100 * day;
let at = now;
beforeEach(() => {
  data.scope = "one";
  data.rows.clear();
  at = now;
  vi.spyOn(Date, "now").mockImplementation(() => at);
  vi.stubGlobal("fetch", vi.fn());
  vi.stubGlobal("MediaRecorder", class {});
});
afterEach(() => {
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const button = (name: string) => screen.getByRole("button", { name });
const click = (name: string) => fireEvent.click(button(name));
const view = (lang = "ja") => render(<TwoTurnPractice lang={lang} />);
const store = (lang = "ja") =>
  historyCache(data.cache as ReadingCache, data.scope, lang);
const event = { kind: "reading", at: now - day, id: "read" } as const;
async function start(term = "駅", lang = "ja") {
  await store(lang).save(term, [event]);
  view(lang);
  fireEvent.change(await screen.findByLabelText("Recent words"), {
    target: { value: term },
  });
  click("Start conversation");
  expect(screen.getByText(term)).toBeTruthy();
}
function finish() {
  click("I replied aloud");
  expect(screen.getByText("Turn 2 of 2")).toBeTruthy();
  click("I replied aloud");
}
async function remember(term = "駅", lang = "ja") {
  await start(term, lang);
  finish();
  click("Save prompted use");
  await screen.findByText("Prompted 1 · Unaided 0");
  cleanup();
  at += day;
  view(lang);
  fireEvent.click(await screen.findByText("Try a new scene"));
  await screen.findByText(/visitor has one afternoon/i);
}

it.each([
  ["ja", "駅"],
  ["es", "lluvia"],
])(
  "tests %s recall in a later setting without revealing the word",
  async (lang, term) => {
    await remember(term, lang);
    expect(document.body.textContent).not.toContain(term);
    finish();
    expect(screen.getByText(term)).toBeTruthy();
    click("Save unaided use");
    await screen.findByText("Prompted 1 · Unaided 1");
    expect(await store(lang).load(term)).toEqual([event]);
    click("Forget speaking counts");
    await screen.findByText(/counts removed/);
    expect((await store(lang).practiceWords())[0].practice).toBeUndefined();
  },
);

it("keeps a hinted word prompted after a minute", async () => {
  await remember();
  click("Show word hint");
  expect(screen.getByText("駅")).toBeTruthy();
  at += 61_000;
  finish();
  expect(screen.queryByText("Save unaided use")).toBeNull();
  click("Save prompted use");
  await screen.findByText("Prompted 2 · Unaided 0");
});

it("does not count rain inside train as a hint", async () => {
  await remember("rain", "en");
  finish();
  expect(button("Save unaided use")).toBeTruthy();
});

it.each([1, 31])(
  "can forget counts after %i days without starting",
  async (days) => {
    await start();
    finish();
    click("Save prompted use");
    await screen.findByText("Prompted 1 · Unaided 0");
    cleanup();
    at += days * day;
    view();
    fireEvent.click(await screen.findByText("Manage speaking counts"));
    click("Keep counts");
    if (days === 1) expect(button("Try a new scene")).toBeTruthy();
    expect(await store().hasSpeakingRecords()).toBe(true);
    click("Manage speaking counts");
    click("Forget all counts for this language");
    await screen.findByText(/Speaking counts removed/);
    expect(await store().hasSpeakingRecords()).toBe(false);
    expect(await store().load("駅")).toEqual([event]);
  },
);

it("never credits an English word shown by the prompt itself", async () => {
  await remember("visitor", "en");
  finish();
  expect(button("Save prompted use")).toBeTruthy();
  expect(screen.queryByText("Save unaided use")).toBeNull();
});

it("leaves activity unchanged on denied recording and skip", async () => {
  await start();
  const baseline = JSON.stringify([...data.rows]);
  click("Record reply");
  await screen.findByText(/Microphone unavailable/);
  click("Skip recording");
  click("Skip this scene");
  expect(screen.getByText(/No use recorded/)).toBeTruthy();
  expect(JSON.stringify([...data.rows])).toBe(baseline);
});

it("suggests a word heard in the selected Japanese line", async () => {
  await store().save("駅", [event]);
  await store().save("紅茶", [{ ...event, at: now }]);
  render(<TwoTurnPractice lang="ja" line="駅に行こう。" />);
  const input = await screen.findByLabelText("Word to practice");
  expect((input as HTMLInputElement).value).toBe("駅");
  click("Start conversation");
  finish();
  expect(button("Save prompted use")).toBeTruthy();
  expect(screen.queryByText("Save unaided use")).toBeNull();
});

it("drops late cross-account saves", async () => {
  await start();
  finish();
  data.scope = "other";
  click("Save prompted use");
  await screen.findByText(/Couldn’t update/);
  expect(await store().practiceWords()).toEqual([]);
  data.scope = "one";
  expect((await store().practiceWords())[0].practice).toBeUndefined();
  expect(await store().load("駅")).toEqual([event]);
});
