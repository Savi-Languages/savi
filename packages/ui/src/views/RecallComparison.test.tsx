// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { LibraryEpisode } from "../lib/driveLibrary";
import {
  firstView,
  nextAttempt,
  startRecall,
  type RecallSession,
} from "../lib/episodeRecall";
import { api } from "../lib/instances";
import { learnerKey, observe } from "../lib/localEvidence";
import EpisodeRecall from "./EpisodeRecall";

vi.mock("../lib/instances", () => ({
  api: { baseUrl: "test", token: "dev:a", postJson: vi.fn() },
}));

const day = 86_400_000;
const clock = 1700000000000;
const episode = { id: "fixture", lang: "ja" } as LibraryEpisode;
const sidecar = {
  title: "Synthetic commute",
  lang: "ja",
  source: "local",
  spans: [],
  lines: ["電車", "駅", "雨"].map((text, i) => ({
    text,
    index: i,
    startMs: i * 2000,
    endMs: i * 2000 + 1000,
    sourceStartMs: i * 2000,
  })),
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  Object.assign(api, { token: "dev:a" });
});

it("excludes future evidence without dropping the other skill", () => {
  observe(learnerKey(), ["電車"], "reading", "again", clock);
  observe(learnerKey(), ["電車"], "listening", "good", clock + 1);
  const first = firstView(sidecar, false, clock).samples[0];
  expect(first.reading).toBe(1667);
  expect(first.listening).toBeNull();
  expect(firstView(sidecar, false, clock + 1).samples[0].listening).toBe(8333);
});

async function reopen(seen = false, data = sidecar) {
  vi.stubGlobal("crypto", webcrypto);
  const session = await startRecall(episode, data, seen);
  return session!;
}
function finish(session: RecallSession) {
  for (let i = 0; i < 6; i++) {
    session.append(nextAttempt(session.read())!.id, i !== 2);
  }
}
async function show(session: RecallSession, close = vi.fn()) {
  const play = vi.fn().mockResolvedValue(undefined);
  await act(async () => {
    render(
      <EpisodeRecall
        session={session}
        source={sidecar.title}
        lines={sidecar.lines}
        lang="ja"
        play={play}
        stop={vi.fn()}
        close={close}
      />,
    );
  });
  return play;
}

async function review() {
  const time = vi.spyOn(Date, "now").mockReturnValue(clock);
  const owner = learnerKey();
  observe(owner, ["電車"], "reading", "again", clock);
  observe(owner, ["駅"], "reading", "good", clock);
  observe(owner, ["雨"], "reading", "exposure", clock);
  const first = (await reopen()).read();
  for (const d of [1, 2]) {
    observe(owner, ["電車"], "reading", "good", clock + d * day);
    observe(owner, ["駅"], "reading", "again", clock + d * day);
  }
  time.mockReturnValue(clock + 2 * day);
  const session = await reopen(true);
  expect(session.read()).toEqual(first);
  return session;
}

function showLine(n: number) {
  fireEvent.click(screen.getByText("Show text for line " + n));
}

it("replays without revealing any words or changing grades", async () => {
  const session = await review();
  finish(session);
  const original = session.read();
  const play = await show(session);
  const hidden = () => {
    expect(screen.queryByText(/電車|駅|雨|Synthetic commute/)).toBeNull();
    expect(document.querySelector(".coast-recall [lang], mark")).toBeNull();
    expect(screen.queryByText(/practice examples/)).toBeNull();
  };
  hidden();
  expect(screen.getByText(/Replay line 2/).textContent).toMatch(
    /Needs practice/,
  );
  showLine(1);
  expect(screen.getByText("電車", { selector: "mark" })).toBeTruthy();
  expect(screen.getByText("Synthetic commute")).toBeTruthy();
  expect(screen.queryByText(/駅|雨/)).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByText(/Replay line 2/));
  });
  hidden();
  expect(play).toHaveBeenCalledWith(sidecar.lines[1]);
  showLine(2);
  expect(screen.getByText("駅")).toBeTruthy();
  showLine(3);
  expect(screen.queryByText("駅")).toBeNull();
  expect(screen.getByText("雨")).toBeTruthy();
  fireEvent.click(screen.getByText("Hide text for line 3"));
  hidden();
  expect(session.read()).toEqual(original);
  expect(screen.queryByText("Yes")).toBeNull();
});

it("rejects a completed replay after another device wins", async () => {
  const session = await review();
  finish(session);
  const close = vi.fn();
  const play = await show(session, close);
  const [base, ...answers] = session.read();
  const winner = {
    ...base,
    samples: base.samples.slice(1),
  };
  const remote = [winner, ...answers.slice(0, 4)];
  vi.mocked(api.postJson).mockResolvedValueOnce(remote);
  expect((await session.sync()).marks).toEqual(remote);
  await act(async () => {
    fireEvent.click(screen.getByText(/Replay line 1/));
  });
  expect(play).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
  expect(session.read()).toEqual(remote);
});

it("groups identical elapsed times without losing the counts", async () => {
  const session = await review();
  finish(session);
  await show(session);
  expect(screen.getByText("reading · 3 of 3 after 2 days")).toBeTruthy();
  expect(screen.getByText("listening · 2 of 3 after 2 days")).toBeTruthy();
});

it("shows improved, weaker and stable lines after two days", async () => {
  const session = await review();
  await show(session);
  expect(screen.queryByText(/電車|駅|雨/)).toBeNull();
  expect(screen.getByText(/reading · 51% → 51%/)).toBeTruthy();
  cleanup();
  finish(session);
  const play = await show(session);
  expect(screen.getByText(/reading · 3 of 3 after 2 days/)).toBeTruthy();
  expect(screen.getByText(/reading · 17% → 64%/)).toBeTruthy();
  expect(screen.getByText(/reading · 83% → 36%/)).toBeTruthy();
  expect(screen.getByText(/reading · 52% → 52%/)).toBeTruthy();
  showLine(1);
  expect(screen.getByText("電車", { selector: "mark" })).toBeTruthy();
  showLine(2);
  expect(screen.queryByText("駅", { selector: "mark" })).toBeNull();
  expect(screen.getByText(/small sample/i)).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByText(/Replay line 3/)));
  expect(play).toHaveBeenCalledWith(sidecar.lines[2]);
  expect(session.read()).toHaveLength(7);
});

it("labels a missing first estimate on an old source", async () => {
  vi.spyOn(Date, "now").mockReturnValue(clock);
  observe(learnerKey(), ["電車"], "reading", "easy", clock);
  const session = await reopen(true);
  finish(session);
  await show(session);
  expect(
    screen.getAllByText(/first estimate unavailable/i).length,
  ).toBeGreaterThan(0);
  showLine(1);
  expect(document.querySelector("mark")).toBeNull();
});

const localKey = (session: RecallSession) =>
  JSON.stringify(["soak.recall.1", session.owner, session.key]) + ":words:1";

it("keeps word scores local and accepts a sync winner", async () => {
  const session = await review();
  const [base] = session.read();
  const saved = localStorage.getItem(localKey(session))!;
  expect(saved).not.toMatch(/電車|駅|雨|Synthetic|fixture/);
  expect(session.originalWords(base)).toEqual(
    [
      { reading: 1667, listening: null },
      { reading: 8333, listening: null },
      { reading: 5238, listening: null },
    ].map((entry) => [entry]),
  );
  const stale = nextAttempt([base])!.id;
  // Same time and cues, different first measurements.
  const winner = firstView(sidecar, true, clock);
  const post = vi.mocked(api.postJson).mockResolvedValueOnce([winner]);
  expect((await session.sync()).marks).toEqual([winner]);
  expect(post).toHaveBeenCalledWith("/v2/episode-recall/" + session.key, base);
  expect(JSON.stringify(post.mock.calls)).not.toMatch(
    /電車|駅|雨|digest|scores/,
  );
  expect(session.originalWords(winner)).toBeUndefined();
  expect(() => session.append(stale, true)).toThrow("Check changed");
  const resumed = await reopen(true);
  expect(resumed.originalWords(resumed.read()[0])).toBeUndefined();
  Object.assign(api, { token: "dev:b" });
  expect(() => resumed.originalWords(base)).toThrow("Account changed");
});

it("keeps legacy lines without backfilling scores", async () => {
  const session = await review();
  localStorage.removeItem(localKey(session));
  const again = await reopen();
  finish(again);
  await show(again);
  expect(screen.getByText(/reading · 17% → 64%/)).toBeTruthy();
  showLine(1);
  expect(document.querySelector("mark")).toBeNull();
  expect(localStorage.getItem(localKey(again))).toBeNull();
});

it("rejects corrupt scores and changed token sets", async () => {
  const session = await review();
  const key = localKey(session);
  const [base] = session.read();
  const saved = JSON.parse(localStorage.getItem(key)!);
  for (const raw of [
    "{",
    JSON.stringify({ ...saved, scores: [] }),
    JSON.stringify({ ...saved, scores: [[null], [], []] }),
    JSON.stringify(saved).replace("1667", "10001"),
  ]) {
    localStorage.setItem(key, raw);
    expect(session.originalWords(base)).toBeUndefined();
  }
  localStorage.setItem(key, JSON.stringify({ ...saved, digest: "other" }));
  finish(session);
  await show(session);
  expect(screen.getByText(/reading · No comparable estimate/)).toBeTruthy();
  showLine(1);
  expect(document.querySelector("mark")).toBeNull();
  expect(screen.queryByText(/17% → 64%/)).toBeNull();
  expect(screen.getByText(/Replay line 1/)).toBeTruthy();
});

it("never transfers estimates to a changed transcript", async () => {
  const session = await review();
  const edited = {
    ...sidecar,
    lines: sidecar.lines.map((l) => ({ ...l, text: l.text + "。" })),
  };
  const changed = await reopen(true, edited);
  expect(changed.key).not.toBe(session.key);
  expect(changed.read()[0].samples.every((s) => s.reading === null)).toBe(true);
  expect((await reopen(true)).read()).toEqual(session.read());
});

it("tracks a later listening check independently of reading", async () => {
  const time = vi.spyOn(Date, "now").mockReturnValue(clock);
  const owner = learnerKey();
  observe(owner, ["電車"], "listening", "episodeMiss", clock);
  const session = await reopen();
  for (const d of [1, 2]) {
    observe(owner, ["電車"], "listening", "episodeHit", clock + d * day);
  }
  time.mockReturnValue(clock + 2 * day);
  finish(session);
  await show(session);
  expect(screen.getAllByText(/listening · 39% → 56%/)).toHaveLength(2);
  showLine(1);
  expect(screen.getByText("電車", { selector: "mark" })).toBeTruthy();
  cleanup();
  observe(owner, ["電車"], "listening", "episodeMiss", clock + 3 * day);
  time.mockReturnValue(clock + 3 * day);
  await show(session);
  showLine(1);
  expect(document.querySelector("mark")).toBeNull();
});

it("requires a new review in the same skill to highlight a word", async () => {
  const time = vi.spyOn(Date, "now").mockReturnValue(clock);
  const owner = learnerKey();
  observe(owner, ["電車"], "reading", "lookup", clock);
  observe(owner, ["電車"], "listening", "again", clock);
  const session = await reopen();
  for (let i = 1; i <= 6; i++) {
    observe(owner, ["電車"], "reading", "exposure", clock + i * day);
  }
  time.mockReturnValue(clock + 6 * day);
  finish(session);
  await show(session);
  expect(screen.getAllByText(/reading · 42% → 5/).length).toBeGreaterThan(0);
  showLine(1);
  expect(document.querySelector("mark")).toBeNull();
});
