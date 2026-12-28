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
import {
  firstView,
  recallSession,
  recallStats,
  recallKey,
  nextAttempt,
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
it("keeps the first view on restart and refuses skipped stages and changed accounts", () => {
  const session = open();
  const first = session.read();
  observe(owner(), ["電車"], "reading", "good", 11);
  expect(open(12).read()).toEqual(first);
  expect(() => session.append(2, true, 13)).toThrow();
  session.append(1, false, 20);
  expect(() => session.append(1, true, 21)).toThrow();
  const resumed = open(30);
  const both = resumed.append(2, true, 1000);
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
it("reconciles a remote first view without reattaching stale grades", async () => {
  const session = open(20);
  session.append(1, true, 30);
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
  session.append(1, null, 20);
  const local = session.append(2, true, 21);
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
it("gates listening on playback and replays a missed cue after reading", async () => {
  const play = vi
    .fn()
    .mockRejectedValueOnce(Error())
    .mockResolvedValue(undefined);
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
