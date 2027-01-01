// @vitest-environment jsdom
import { afterEach, it, expect, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  screen,
  render,
  act,
} from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { api } from "../lib/instances";
import { learnerKey, observe } from "../lib/localEvidence";
import { buildEpisodeReading } from "../lib/episodeReading";
import {
  firstView,
  readingRecallAfter,
  listeningChecks,
  recallSession,
  recallStats,
  recallKey,
  nextAttempt,
  type RecallSession,
  type Snapshot,
} from "../lib/episodeRecall";
import type { LibraryEpisode } from "../lib/driveLibrary";
import EpisodeRecall from "./EpisodeRecall";

vi.mock("../lib/instances", () => ({
  api: { baseUrl: "test", token: "dev:a", postJson: vi.fn() },
}));
const line = {
  index: 12,
  text: "電車",
  startMs: 50,
  endMs: 1050,
  sourceStartMs: 50,
};
const s = {
  title: "title",
  source: "local",
  spans: [],
  lines: [line],
  lang: "ja",
};
const owner = () => learnerKey()!;
const open = (at = 10) =>
  recallSession(owner(), "key", firstView(s, false, at), 1);
function answer(session: RecallSession, result: boolean | null, at: number) {
  return session.append(nextAttempt(session.read())!.id, result, at);
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  Object.assign(api, { token: "dev:a" });
});

it("bounds the sample and only uses supported, pre-view evidence", () => {
  const many = { ...s, lines: Array.from({ length: 100 }, () => line) };
  const sample = firstView(many, false, 10).samples;
  expect(sample.map((x) => x.cue)).toEqual([10, 30, 50, 70, 90]);
  expect(sample[0].reading).toBeNull();
  observe(owner(), ["電車"], "reading", "good", 11);
  expect(firstView(s, false, 12).samples[0].reading).toBeGreaterThan(5000);
  expect(firstView(s, true, 12).samples[0].reading).toBeNull();
  expect(firstView(s, false, 12).samples[0].listening).toBeNull();
});
it("preserves first view and checks stage and account on restart", () => {
  const session = open();
  const first = session.read();
  observe(owner(), ["電車"], "reading", "good", 11);
  expect(open(12).read()).toEqual(first);
  expect(() => session.append("invalid", true, 13)).toThrow();
  const listening = nextAttempt(first)!.id;
  session.append(listening, false, 20);
  expect(() => session.append(listening, true, 21)).toThrow();
  const resumed = open(30);
  const both = answer(resumed, true, 1000);
  expect(recallStats(both, "listening")).toEqual({
    n: 1,
    hits: 0,
    elapsed: [10],
  });
  expect(recallStats(both, "reading")).toEqual({
    n: 1,
    hits: 1,
    elapsed: [990],
  });
  Object.assign(api, { token: "dev:b" });
  expect(() => resumed.read()).toThrow();
  expect(open(8000).read()).toHaveLength(1);
});
it("keys by exact source and transcript timing, not title", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const ep = { id: "a", lang: "ja" } as LibraryEpisode;
  const key = await recallKey(ep, s);
  expect(await recallKey(ep, { ...s, title: "new" })).toBe(key);
  expect(await recallKey({ ...ep, id: "b" }, s)).not.toBe(key);
  expect(
    await recallKey(ep, { ...s, lines: [{ ...line, startMs: 51 }] }),
  ).not.toBe(key);
});
it("links only later listening checks to the exact saved lines", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const ep = {
    id: "lake",
    title: "Lake",
    lang: "ja",
    source: "daemon",
  } as LibraryEpisode;
  const copy = {
    ...s,
    lines: [
      line,
      {
        ...line,
        index: 13,
        text: "雨",
        sourceStartMs: 1100,
        startMs: 1100,
        endMs: 2100,
      },
    ],
  };
  const doc = await buildEpisodeReading(ep, copy, null, null);
  const check = (after: number, until = 80) =>
    readingRecallAfter(owner(), doc, after, until);
  expect(await check(1)).toBeUndefined();
  expect(localStorage.length).toBe(0);
  const session = recallSession(
    owner(),
    await recallKey(ep, copy),
    firstView(copy, false, 10),
    2,
  );
  answer(session, null, 20);
  answer(session, true, 30);
  expect(await check(10)).toBeUndefined();
  answer(session, false, 40);
  expect(await check(39)).toEqual({ at: 40, result: false });
  expect(await check(40)).toBeUndefined();
  expect(await check(20, 39)).toBeUndefined();
  doc.sentences[1].text = "雪";
  expect(await check(39)).toBeUndefined();
  doc.sentences[1].text = "雨";
  doc.sentences[1].startMs = 1101;
  expect(await check(39)).toBeUndefined();
  doc.sentences[1].startMs = 1100;
  const pending = check(39);
  Object.assign(api, { token: "dev:elsewhere" });
  await expect(pending).rejects.toThrow("Account changed");
  expect(await check(39)).toBeUndefined();
  expect(api.postJson).not.toHaveBeenCalled();
});

it("treats blocked local recall storage as missing evidence", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const ep = { id: "a", title: "Lake", lang: "ja" } as LibraryEpisode;
  const doc = await buildEpisodeReading(ep, s, null, null);
  const blocked = vi
    .spyOn(Storage.prototype, "getItem")
    .mockImplementation(() => {
      throw new DOMException("Blocked", "SecurityError");
    });
  try {
    expect(await listeningChecks(owner(), ep, s)).toEqual(new Map());
    expect(await readingRecallAfter(owner(), doc, 12)).toBeUndefined();
  } finally {
    blocked.mockRestore();
  }
});

it("reads listening checks without recording a new view", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const ep = { id: "original", lang: "ja" } as LibraryEpisode;
  const key = await recallKey(ep, s);
  expect(await listeningChecks(owner(), ep, s)).toEqual(new Map());
  expect(localStorage.length).toBe(0);
  const session = recallSession(owner(), key, firstView(s, true, 1), 1);
  answer(session, null, 12);
  answer(session, true, 13);
  expect(await listeningChecks(owner(), ep, s)).toEqual(new Map());
  const cache = JSON.stringify(["soak.recall.1", owner(), key]);
  localStorage.setItem(cache, "{");
  expect(await listeningChecks(owner(), ep, s)).toEqual(new Map());
  expect(localStorage.getItem(cache)).toBe("{");
  expect(api.postJson).not.toHaveBeenCalled();
});
it("rejects an account change during an offline listening lookup", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const ep = { id: "original", lang: "ja" } as LibraryEpisode;
  const session = recallSession(
    owner(),
    await recallKey(ep, s),
    firstView(s, true, 1),
    1,
  );
  answer(session, false, 12);
  expect(await listeningChecks(owner(), ep, s)).toEqual(new Map([[0, false]]));
  const changed = { ...s, lines: [{ ...line, startMs: 51 }] };
  expect(await listeningChecks(owner(), ep, changed)).toEqual(new Map());
  const lookup = listeningChecks(owner(), ep, s);
  Object.assign(api, { token: "dev:b" });
  await expect(lookup).rejects.toThrow("Account changed");
  expect(await listeningChecks(owner(), ep, s)).toEqual(new Map());
});
it("adopts the remote first view without stale grades", async () => {
  const session = open(20);
  answer(session, true, 30);
  const first = firstView(s, false, 5);
  const post = vi.mocked(api.postJson);
  post.mockRejectedValueOnce(Error()).mockResolvedValueOnce([first]);
  expect((await session.sync()).synced).toBe(false);
  expect((await session.sync()).marks).toEqual([first]);
  expect(nextAttempt(open().read())?.slot).toBe(1);
  expect(JSON.stringify(post.mock.calls)).not.toContain("電車");
});
it("sends pending answers in order and excludes skipped lines", async () => {
  const session = open();
  answer(session, null, 20);
  const local = answer(session, true, 21);
  vi.mocked(api.postJson).mockImplementation(async (_, body) => {
    const slot = (body as { slot: number }).slot;
    return local.slice(0, slot + 1);
  });
  const { marks, synced } = await session.sync();
  expect(synced).toBe(true);
  expect(marks).toEqual(local);
  expect(recallStats(marks, "listening").n).toBe(0);
  expect(vi.mocked(api.postJson)).toHaveBeenCalledTimes(3);
});
const played = async (_cue: unknown, onProgress?: () => void) => {
  onProgress?.();
};

it("requires playback and replays misses after reading", async () => {
  const play = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockImplementation(played);
  const session = open();
  render(
    <EpisodeRecall
      lang="ja"
      session={session}
      lines={[line]}
      play={play}
      stop={vi.fn()}
      close={vi.fn()}
    />,
  );
  const click = (text: string) => fireEvent.click(screen.getByText(text));
  click("Start recall check");
  expect(screen.queryByText("電車")).toBeNull();
  await act(async () => {
    click("Play original audio");
  });
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.getByText("Yes").hasAttribute("disabled")).toBe(true);
  await act(async () => {
    click("Play original audio");
  });
  click("Not yet");
  expect(screen.getByText("電車")).toBeTruthy();
  click("Yes");
  expect(screen.getByText(/listening · 0 of 1/)).toBeTruthy();
  expect(screen.getByText(/reading · 1 of 1/)).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByText(/Replay line/));
  });
  expect(play).toHaveBeenLastCalledWith(line);
  expect(session.read()).toHaveLength(3);
});

const pair = { ...s, lines: [line, { ...line, index: 13, text: "駅" }] };
const two = () => recallSession(owner(), "pair", firstView(pair, false, 10), 2);
function pending<T>() {
  let resolve!: (result: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function dialog(play = vi.fn().mockImplementation(played)) {
  const session = two();
  const stop = vi.fn();
  const close = vi.fn();
  render(
    <EpisodeRecall
      lang="ja"
      session={session}
      lines={pair.lines}
      play={play}
      stop={stop}
      close={close}
    />,
  );
  const click = (name: string) => fireEvent.click(screen.getByText(name));
  click("Start recall check");
  return { session, stop, close, click };
}

it("adopts a shorter sample with the same time and prefix", async () => {
  const local = two();
  answer(local, true, 11);
  answer(local, false, 12);
  answer(local, true, 13);
  const winner = firstView(s, false, 10);
  vi.mocked(api.postJson).mockResolvedValueOnce([winner]);
  expect(await local.sync()).toEqual({ marks: [winner], synced: true });
  expect(local.read()).toEqual([winner]);
  expect(api.postJson).toHaveBeenCalledTimes(1);
});

it("keeps offline answers after an invalid snapshot", async () => {
  const session = two();
  const local = answer(session, true, 11);
  const [base, grade] = local;
  const [a, b] = base.samples;
  for (const data of [
    [{ ...base, samples: [{ ...a, listening: 10001 }, b] }],
    [{ ...base, samples: [a, { ...b, reading: -1 }] }],
    [{ ...base, samples: [{ ...a, listening: 0.5 }, b] }],
    [{ ...base, samples: [b, a] }],
    [{ ...base, samples: [a, a] }],
    [{ ...base, result: true }],
    [{ ...base, at: 0, anchor: 0 }],
    [base, { ...grade, result: "yes" }],
    [base, { ...grade, samples: [a] }],
    [base, { ...grade, at: "11" }],
    [base, { ...grade, slot: 2 }],
    [base, { ...grade, anchor: 9 }],
  ]) {
    vi.mocked(api.postJson).mockResolvedValueOnce(data);
    expect(await session.sync()).toEqual({ marks: local, synced: false });
    expect(session.read()).toEqual(local);
  }
  expect(api.postJson).toHaveBeenCalledTimes(12);
});

it("shares the startup sync and sends a concurrent answer", async () => {
  const session = open();
  const base = session.read();
  const server = pending<typeof base>();
  const post = vi.mocked(api.postJson);
  post.mockReturnValueOnce(server.promise);
  const startup = session.sync();
  const dialogSync = session.sync();
  const local = answer(session, false, 11);
  const winner = [base[0], { ...local[1], result: true }];
  post.mockResolvedValueOnce(winner);
  server.resolve(base);
  expect(await startup).toEqual({ marks: winner, synced: true });
  expect(await dialogSync).toEqual({ marks: winner, synced: true });
  expect(
    post.mock.calls.map(([, body]) => (body as { slot: number }).slot),
  ).toEqual([0, 1]);
});

it("does not apply a response under a different learner", async () => {
  const session = open();
  const original = session.read();
  vi.mocked(api.postJson).mockResolvedValueOnce([firstView(s, true, 11)]);
  const sync = session.sync();
  Object.assign(api, { token: "dev:b" });
  await expect(sync).rejects.toThrow("Account changed");
  Object.assign(api, { token: "dev:a" });
  expect(session.read()).toEqual(original);
});

it("retries an answer after a lost acknowledgement", async () => {
  const session = two();
  const first = session.read();
  const local = answer(session, null, 12);
  const post = vi.mocked(api.postJson);
  post.mockResolvedValueOnce(first).mockResolvedValueOnce(first);
  expect(await session.sync()).toEqual({ marks: local, synced: false });
  expect(session.read()).toEqual(local);
  post.mockResolvedValueOnce(local);
  expect(await session.sync()).toEqual({ marks: local, synced: true });
  expect(
    post.mock.calls.map(([, body]) => (body as { slot: number }).slot),
  ).toEqual([0, 1, 0]);
});

it("keeps cached text or unexpected fields out of recall uploads", async () => {
  const session = two();
  const [base] = session.read();
  const key = JSON.stringify(["soak.recall.1", owner(), session.key]);
  for (const data of [
    [{ ...base, path: "synthetic" }],
    [{ ...base, samples: [{ ...base.samples[0], text: line.text }] }],
    [{ ...base, samples: [{ ...base.samples[0], cue: 2 }] }],
  ]) {
    localStorage.setItem(key, JSON.stringify(data));
    await expect(session.sync()).rejects.toThrow("Check unavailable");
  }
  expect(api.postJson).not.toHaveBeenCalled();
});

it("waits for actual playback and ignores a superseded clock", async () => {
  const play = vi.fn().mockResolvedValue(undefined);
  const { click, session } = dialog(play);
  const disabled = () => screen.getByText("Yes").hasAttribute("disabled");
  await act(async () => {
    click("Play original audio");
  });
  expect(disabled()).toBe(true);
  expect(screen.getByText(/Waiting for audio/)).toBeTruthy();
  click("Not yet");
  expect(session.read()).toHaveLength(1);
  expect(screen.queryByText("電車")).toBeNull();
  await act(async () => {
    click("Play original audio");
  });
  act(() => play.mock.calls[0][1]());
  expect(disabled()).toBe(true);
  act(() => play.mock.calls[1][1]());
  expect(disabled()).toBe(false);
  expect(screen.queryByText(/Waiting for audio/)).toBeNull();
  click("Yes");
  expect(screen.getByText("Line 1 · reading")).toBeTruthy();
});

it("ignores clock updates under a different account", async () => {
  const play = vi.fn().mockResolvedValue(undefined);
  const { click, close } = dialog(play);
  await act(async () => {
    click("Play original audio");
  });
  Object.assign(api, { token: "dev:b" });
  act(() => play.mock.calls[0][1]());
  expect(close).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Yes").hasAttribute("disabled")).toBe(true);
});

it("requires new audio when sync replaces the cue", async () => {
  const server = pending<Snapshot["marks"]>();
  vi.mocked(api.postJson).mockReturnValueOnce(server.promise);
  const play = vi.fn().mockImplementation(played);
  const { click, stop } = dialog(play);
  await act(async () => {
    click("Play original audio");
  });
  expect(screen.getByText("Yes").hasAttribute("disabled")).toBe(false);
  const base = firstView(pair, false, 10);
  await act(async () => {
    server.resolve([{ ...base, samples: base.samples.slice(1) }]);
  });
  expect(stop).toHaveBeenCalled();
  expect(screen.getByText("Yes").hasAttribute("disabled")).toBe(true);
  await act(async () => {
    click("Play original audio");
  });
  expect(play).toHaveBeenLastCalledWith(pair.lines[1], expect.any(Function));
  expect(screen.getByText("Yes").hasAttribute("disabled")).toBe(false);
});

it("rejects a grade if the baseline changed during replay", async () => {
  vi.mocked(api.postJson).mockRejectedValueOnce(Error());
  const { click, close, session } = dialog();
  await act(async () => {
    click("Play original audio");
  });
  const winner = firstView(pair, false, 11);
  vi.mocked(api.postJson).mockResolvedValueOnce([winner]);
  await two().sync();
  click("Yes");
  expect(session.read()).toEqual([winner]);
  expect(close).toHaveBeenCalledTimes(1);
});

it("ignores superseded playback and late errors after skip", async () => {
  const first = pending<void>();
  const retry = pending<void>();
  const play = vi
    .fn()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(retry.promise);
  const { click } = dialog(play);
  click("Play original audio");
  click("Play original audio");
  await act(async () => {
    first.resolve();
  });
  expect(screen.getByText("Yes").hasAttribute("disabled")).toBe(true);
  click("Skip");
  await act(async () => {
    retry.reject(Error());
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Line 1 · reading")).toBeTruthy();
});
