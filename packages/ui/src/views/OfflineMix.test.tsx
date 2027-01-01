// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { webcrypto } from "node:crypto";
import {
  firstView,
  nextAttempt,
  recallKey,
  recallSession,
} from "../lib/episodeRecall";
import * as evidence from "../lib/localEvidence";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import OfflineMix from "./OfflineMix";
import { configurePlaybackElement } from "../lib/playbackElement";
import { bumpLibrary } from "../lib/libraryRevision";
import { queue } from "../lib/instances";
import { selfAudio } from "../lib/selfAudio";
import type { EngagementSessionPayload } from "../lib/types";
import {
  checkMix,
  copies,
  mixStorage,
  openMixSource,
  verifyMixSource,
  plan,
  type Copy,
} from "../lib/offlineMix";
import { watchReviewRequest } from "../lib/watchReview";

vi.mock("../lib/offlineMix", async (original) => ({
  ...(await original<typeof import("../lib/offlineMix")>()),
  checkMix: vi.fn(),
  copies: vi.fn(),
  openMixSource: vi.fn(),
  verifyMixSource: vi.fn(),
}));
vi.mock("../lib/watchReview", () => ({ watchReviewRequest: vi.fn() }));

const key = mixStorage("fixture", "ja");
const clip = { source: "a", start: 1000, end: 4000, saved: false };
const next = { ...clip, start: 5000, end: 8000 };
const file = { url: "blob:synthetic", revoke: vi.fn() };
const copy = {
  source: "a",
  ep: { id: "ep", title: "Fixture" },
  sidecar: {
    lines: [clip, next].map(({ start, end }, index) => ({
      index,
      text: "猫。",
      startMs: start,
      endMs: end,
      sourceStartMs: start,
    })),
  },
} as Copy;

function media(metadata = true) {
  const player = document.createElement("audio");
  player.src = file.url;
  let paused = true;
  let ready = metadata;
  Object.defineProperties(player, {
    readyState: { get: () => Number(ready) },
    paused: { get: () => paused },
  });
  player.play = vi.fn(async () => {
    paused = false;
  });
  player.pause = vi.fn(() => {
    if (paused) return;
    paused = true;
    player.dispatchEvent(new Event("pause"));
  });
  function load() {
    ready = true;
    player.dispatchEvent(new Event("loadedmetadata"));
  }
  player.load = vi.fn(load);
  return player;
}
function restore(clips = [clip], offset = 0) {
  const mix = plan(clips, 60000, 0);
  localStorage.setItem(
    key,
    JSON.stringify({ mix, position: { index: 0, offset } }),
  );
}
function open(close = vi.fn()) {
  return render(
    <OfflineMix owner="fixture" lang="ja" episodes={[]} close={close} />,
  );
}
const button = (name: string) => screen.getByRole("button", { name });
const seek = () => screen.getByRole("slider", { name: "Clip position" });
async function start() {
  await waitFor(() =>
    expect(button("Play mix").hasAttribute("disabled")).toBe(false),
  );
  fireEvent.click(button("Play mix"));
}
let browser: HTMLAudioElement;
beforeEach(() => {
  browser = media();
  vi.stubGlobal("Audio", function () {
    return browser;
  });
  vi.mocked(copies).mockResolvedValue({ ready: [copy], failed: 0 });
  vi.mocked(openMixSource).mockResolvedValue(file);
  vi.mocked(verifyMixSource).mockResolvedValue(copy.sidecar);
  restore();
});
afterEach(() => {
  cleanup();
  configurePlaybackElement(null);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.mocked(checkMix).mockReset();
  localStorage.clear();
});

function recordTime() {
  let now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  vi.spyOn(Date, "now").mockImplementation(() => 1800000000000 + now);
  const scope = JSON.stringify(["https://fixture.invalid", "qa"]);
  vi.spyOn(queue, "currentOwner").mockReturnValue("qa");
  vi.spyOn(queue, "currentScope").mockReturnValue(scope);
  const save = vi
    .spyOn(queue, "enqueue")
    .mockResolvedValue({} as Awaited<ReturnType<typeof queue.enqueue>>);
  const release = vi.fn();
  const hold = vi.spyOn(selfAudio, "hold").mockReturnValue(release);
  const advance = (ms: number, position: number) => {
    now += ms;
    act(() => {
      browser.currentTime = position;
      browser.dispatchEvent(new Event("timeupdate"));
    });
  };
  return { save, scope, advance, hold, release };
}

it("excludes seeks, pauses and skips from listening time", async () => {
  const { save, scope, advance, hold, release } = recordTime();
  restore([clip, next]);
  open();
  await start();
  advance(600, 1.6);
  fireEvent.change(seek(), { target: { value: "2300" } });
  advance(300, 3.6);
  fireEvent.click(button("Pause mix"));
  advance(8000, 3.6);
  fireEvent.click(button("Skip"));
  await start();
  advance(400, 5.4);
  fireEvent.click(button("Skip"));
  await screen.findByText("Mix complete");
  const ids = new Set<string>();
  const durations = save.mock.calls.map(([kind, raw, options]) => {
    const session = raw as EngagementSessionPayload;
    expect(kind).toBe("session");
    expect(session).toMatchObject({
      kind: "relisten",
      lang: "ja",
      source: "relisten:Offline mix",
    });
    expect(options).toEqual({ id: session.id, owner: "qa", scope });
    expect(JSON.stringify(raw)).not.toMatch(/fixture|猫|blob:|synthetic/i);
    ids.add(session.id);
    return session.engagedMs;
  });
  expect(durations.reduce((sum, n) => sum + n, 0)).toBe(1300);
  expect(ids.size).toBe(durations.length);
  expect(hold).toHaveBeenCalledTimes(2);
  expect(release).toHaveBeenCalledTimes(2);
});

it("does not count stalls or duplicate page and clip endings", async () => {
  const { save, advance } = recordTime();
  const view = open();
  await start();
  advance(5000, 1);
  advance(120, 1.12);
  act(() => window.dispatchEvent(new Event("pagehide")));
  act(() => window.dispatchEvent(new Event("pagehide")));
  advance(5000, 4.5);
  act(() => browser.dispatchEvent(new Event("ended")));
  view.unmount();
  expect(
    save.mock.calls.map(
      ([, value]) => (value as EngagementSessionPayload).engagedMs,
    ),
  ).toEqual([120, 2880]);
});

it("warns when local listening credit could not be queued", async () => {
  const { save, advance } = recordTime();
  save.mockRejectedValueOnce(new Error("Full"));
  open();
  await start();
  advance(120, 1.12);
  fireEvent.click(button("Pause mix"));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /listening time/i,
  );
  expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(120);
});

it("saves a ten-minute target across restarts", async () => {
  localStorage.clear();
  const view = open();
  await waitFor(() =>
    expect(button("Build mix").hasAttribute("disabled")).toBe(false),
  );
  for (const n of [1, 5, 15]) {
    expect(button(n + " min").getAttribute("aria-pressed")).toBe(
      String(n === 5),
    );
  }
  fireEvent.click(button("10 min"));
  fireEvent.click(button("Build mix"));
  expect(await screen.findByText("0:06 total · 0:00 saved")).toBeTruthy();
  const short = /9:54 short of 10:00/;
  expect(screen.getByText(short)).toBeTruthy();
  fireEvent.click(button("1 min"));
  expect(screen.getByText(short)).toBeTruthy();
  view.unmount();
  open();
  expect(await screen.findByText(short)).toBeTruthy();
  expect(button("10 min").getAttribute("aria-pressed")).toBe("true");
  expect(watchReviewRequest).not.toHaveBeenCalled();
});

it("restricts recent material to the last seven days", async () => {
  const now = 1800000000000;
  vi.spyOn(Date, "now").mockReturnValue(now);
  const week = 7 * 86400000;
  const ready = [now - week, now - week - 1, now + 1, null, NaN].map(
    (createdAtMs, i) => ({
      ...copy,
      source: "recording-" + i,
      ep: { ...copy.ep, createdAtMs },
    }),
  );
  vi.mocked(copies).mockResolvedValue({ ready, failed: 0 });
  open();
  await screen.findByRole("slider");
  fireEvent.click(button("Recent"));
  fireEvent.click(button("Replace mix"));
  await screen.findByText("0:06 total · 0:00 saved");
  const saved = JSON.parse(localStorage.getItem(key)!);
  expect(saved.mix.clips.map((c: { source: string }) => c.source)).toEqual([
    "recording-0",
    "recording-0",
  ]);
  expect(watchReviewRequest).not.toHaveBeenCalled();
});

it("uses answered listening checks and keeps the choice", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const learner = vi.spyOn(evidence, "learnerKey").mockReturnValue("learner-a");
  const id = await recallKey(copy.ep, copy.sidecar);
  const review = recallSession(
    "learner-a",
    id,
    firstView(copy.sidecar, true, 1, "ja"),
    2,
  );
  // Missed first line, read it correctly, understood the second line.
  for (const answer of [false, true, true]) {
    review.append(nextAttempt(review.read())!.id, answer, 20);
  }
  const old = JSON.stringify(review.read());
  const view = open();
  await screen.findByRole("slider");
  fireEvent.click(button("Difficult"));
  fireEvent.click(button("Replace mix"));
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(key)!).mix.request?.focus).toBe(
      "difficult",
    ),
  );
  expect(JSON.parse(localStorage.getItem(key)!).mix.clips).toEqual([clip]);
  view.unmount();
  open();
  await screen.findByRole("slider");
  expect(button("Difficult").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("Familiar"));
  fireEvent.click(button("Replace mix"));
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(key)!).mix.clips).toEqual([next]),
  );
  expect(JSON.stringify(review.read())).toBe(old);
  const saved = localStorage.getItem(key);
  const count = localStorage.length;
  learner.mockReturnValue("learner-b");
  fireEvent.click(button("Replace mix"));
  await screen.findByText(/No familiar lines/);
  expect(localStorage.length).toBe(count);
  expect(localStorage.getItem(key)).toBe(saved);
  expect(watchReviewRequest).not.toHaveBeenCalled();
});

it("shows a saved shortfall without substituting other clips", async () => {
  vi.mocked(watchReviewRequest).mockResolvedValueOnce({ items: [] });
  open();
  await screen.findByRole("slider");
  fireEvent.click(button("10 min"));
  fireEvent.click(button("Half saved"));
  fireEvent.click(button("Replace mix"));
  expect(await screen.findByText(/5:00 short on saved dialogue/)).toBeTruthy();
  expect(screen.getByText("0:06 total · 0:00 saved")).toBeTruthy();
  expect(screen.getByText(/9:54 short of 10:00/)).toBeTruthy();
});

it("loads the native clip before requiring a play gesture", async () => {
  restore([clip, next], 650);
  const first = media(false);
  const second = media(false);
  const factory = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockReturnValueOnce(second);
  configurePlaybackElement(factory);
  open();
  await waitFor(() => expect(factory).toHaveBeenCalledOnce());
  expect(first.load).toHaveBeenCalledOnce();
  expect(factory).toHaveBeenCalledWith(file.url, {
    startMs: 1650,
    mixStartMs: 1000,
    endMs: 4000,
  });
  expect(first.play).not.toHaveBeenCalled();
  await start();
  act(() => {
    first.currentTime = 4;
    first.dispatchEvent(new Event("ended"));
  });
  await waitFor(() => expect(second.play).toHaveBeenCalledOnce());
  expect(factory).toHaveBeenLastCalledWith(file.url, {
    startMs: 5000,
    mixStartMs: 5000,
    endMs: 8000,
  });
  expect(second.currentTime).toBe(5);
});

it("replays one completed clip from its own start", async () => {
  open();
  await start();
  act(() => {
    browser.currentTime = 4;
    browser.dispatchEvent(new Event("timeupdate"));
  });
  expect(screen.getByText("Mix complete")).toBeTruthy();
  await start();
  expect(browser.play).toHaveBeenCalledTimes(2);
  expect(browser.currentTime).toBe(1);
  expect(browser.paused).toBe(false);
});

it("stops a playing final clip on Skip and rewinds it", async () => {
  open();
  await start();
  browser.currentTime = 2;
  fireEvent.click(button("Skip"));
  expect(browser.paused).toBe(true);
  expect(browser.currentTime).toBe(1);
  expect(screen.getByText("Mix complete")).toBeTruthy();
  expect(JSON.parse(localStorage.getItem(key)!).position).toEqual({
    index: 0,
    offset: 0,
  });
});

it("honors seeks made before media metadata arrives", async () => {
  browser = media(false);
  open();
  await waitFor(() => expect(openMixSource).toHaveBeenCalledOnce());
  fireEvent.change(seek(), { target: { value: "2100" } });
  act(() => browser.load());
  await start();
  expect(browser.currentTime).toBe(3.1);
});

it("reopens a failed source and drops the old URL on retry", async () => {
  open();
  await start();
  act(() => browser.dispatchEvent(new Event("error")));
  expect(screen.getByRole("alert").textContent).toMatch(/Retry/);
  fireEvent.click(button("Retry"));
  await waitFor(() => expect(openMixSource).toHaveBeenCalledTimes(2));
  expect(file.revoke).toHaveBeenCalledOnce();
  await start();
  expect(browser.play).toHaveBeenCalledTimes(2);
});

it("reopens the source after skipping a failed decoder", async () => {
  restore([clip, next]);
  browser = media(false);
  open();
  await waitFor(() => expect(openMixSource).toHaveBeenCalledOnce());
  act(() => browser.dispatchEvent(new Event("error")));
  expect(button("Retry")).toBeTruthy();
  fireEvent.click(button("Skip"));
  await waitFor(() => expect(openMixSource).toHaveBeenCalledTimes(2));
  expect(file.revoke).toHaveBeenCalledOnce();
  act(() => browser.load());
  await start();
  expect(browser.currentTime).toBe(5);
});

it("does not play a prepared clip after an account switch", async () => {
  const close = vi.fn();
  open(close);
  await waitFor(() =>
    expect(button("Play mix").hasAttribute("disabled")).toBe(false),
  );
  vi.mocked(checkMix).mockImplementation(() => {
    throw Error("Account changed");
  });
  fireEvent.click(button("Play mix"));
  expect(browser.play).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("saves short progress on pause and releases on close", async () => {
  const view = open();
  await start();
  browser.currentTime = 1.12;
  fireEvent.click(button("Pause mix"));
  expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(120);
  view.unmount();
  expect(file.revoke).toHaveBeenCalledOnce();
});

it("can pause while the following native clip loads", async () => {
  restore([clip, next]);
  const first = media();
  const second = media(false);
  vi.mocked(second.load).mockImplementationOnce(() => {});
  const factory = vi
    .fn()
    .mockReturnValueOnce(first)
    .mockReturnValueOnce(second);
  configurePlaybackElement(factory);
  open();
  await start();
  act(() => {
    first.currentTime = 4;
    first.dispatchEvent(new Event("ended"));
  });
  await waitFor(() => expect(second.load).toHaveBeenCalledOnce());
  expect(button("Pause mix").hasAttribute("disabled")).toBe(false);
  fireEvent.click(button("Pause mix"));
  act(() => second.load());
  expect(second.play).not.toHaveBeenCalled();
  await start();
  expect(second.play).toHaveBeenCalledOnce();
});

it("honors Pause during a pending play request", async () => {
  let cancel!: () => void;
  vi.mocked(browser.play).mockImplementationOnce(
    () =>
      new Promise<void>((_, reject) => {
        cancel = () => reject(new DOMException("Cancelled", "AbortError"));
      }),
  );
  open();
  await start();
  fireEvent.click(button("Pause mix"));
  await act(async () => cancel());
  expect(screen.queryByRole("alert")).toBeNull();
  await start();
  expect(browser.paused).toBe(false);
});

it("keeps a paused mix when the saved list is unavailable", async () => {
  vi.mocked(watchReviewRequest).mockRejectedValueOnce(new Error("Offline"));
  restore([clip], 320);
  const saved = localStorage.getItem(key);
  open();
  await screen.findByRole("slider");
  fireEvent.click(button("Saved only"));
  fireEvent.click(button("Replace mix"));
  expect((await screen.findByRole("alert")).textContent).toMatch(/unchanged/);
  expect(localStorage.getItem(key)).toBe(saved);
  await start();
  expect(browser.currentTime).toBe(1.32);
});

it("stops using a removed download after the library changes", async () => {
  restore([clip, next]);
  open();
  await start();
  vi.mocked(copies).mockResolvedValue({ ready: [], failed: 1 });
  act(() => bumpLibrary());
  await screen.findByText(/Recording unavailable/);
  expect(browser.paused).toBe(true);
  expect(file.revoke).toHaveBeenCalledOnce();
  expect(button("Play mix").hasAttribute("disabled")).toBe(true);
  expect(screen.queryByRole("button", { name: "Open scene" })).toBeNull();
  fireEvent.click(button("Skip"));
  expect(openMixSource).toHaveBeenCalledOnce();
});

it("checks access again before resuming a paused download", async () => {
  open();
  await start();
  fireEvent.click(button("Pause mix"));
  vi.mocked(verifyMixSource).mockRejectedValueOnce(Error("Removed"));
  fireEvent.click(button("Play mix"));
  await screen.findByText(/Recording unavailable/);
  expect(browser.play).toHaveBeenCalledOnce();
  expect(file.revoke).toHaveBeenCalledOnce();
});

it("discards a pending access check after another pause", async () => {
  open();
  await start();
  fireEvent.click(button("Pause mix"));
  let release!: () => void;
  vi.mocked(verifyMixSource).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(copy.sidecar);
      }),
  );
  fireEvent.click(button("Play mix"));
  fireEvent.click(button("Pause mix"));
  await act(async () => release());
  expect(browser.play).toHaveBeenCalledOnce();
  expect(button("Play mix")).toBeTruthy();
});

it("keeps the paused cursor during a pending resume check", async () => {
  restore([clip, next], 600);
  open();
  await start();
  fireEvent.click(button("Pause mix"));
  let release!: () => void;
  vi.mocked(verifyMixSource).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve(copy.sidecar);
      }),
  );
  fireEvent.click(button("Play mix"));
  act(() => {
    browser.currentTime = 4;
    Object.defineProperty(browser, "ended", { value: true });
    browser.dispatchEvent(new Event("timeupdate"));
    browser.dispatchEvent(new Event("ended"));
  });
  expect(JSON.parse(localStorage.getItem(key)!).position).toEqual({
    index: 0,
    offset: 600,
  });
  await act(async () => release());
  expect(browser.currentTime).toBe(1.6);
  expect(browser.play).toHaveBeenCalledTimes(2);
});

it("rechecks a cached recording before playing the next clip", async () => {
  restore([clip, next]);
  open();
  await start();
  vi.mocked(verifyMixSource).mockRejectedValueOnce(Error("Removed"));
  fireEvent.click(button("Skip"));
  await screen.findByText(/Recording unavailable/);
  expect(browser.play).toHaveBeenCalledOnce();
  expect(file.revoke).toHaveBeenCalledOnce();
  expect(openMixSource).toHaveBeenCalledOnce();
});

it("opens each original scene without moving the cursor", async () => {
  restore([clip, next], 340);
  const lines = copy.sidecar.lines.map((line, i) => ({
    ...line,
    text: i ? "大雨" : "大雪",
    sourceStartMs: i ? 42000 : 35000,
  }));
  vi.mocked(verifyMixSource).mockResolvedValue({ ...copy.sidecar, lines });
  open();
  await screen.findByRole("slider");
  fireEvent.click(button("Open scene"));
  expect((await screen.findByText("大雪")).closest("mark")).toBeTruthy();
  expect(screen.getByText(/0:35/)).toBeTruthy();
  expect(screen.getByText("大雨").closest("mark")).toBeNull();
  expect((seek() as HTMLInputElement).value).toBe("340");
  fireEvent.click(button("Skip"));
  expect(screen.queryByText("大雪")).toBeNull();
  fireEvent.click(button("Open scene"));
  expect((await screen.findByText("大雨")).closest("mark")).toBeTruthy();
  expect(screen.getByText(/0:42/)).toBeTruthy();
  expect(browser.play).not.toHaveBeenCalled();
  expect(watchReviewRequest).not.toHaveBeenCalled();
});

it("withholds scene text if access is revoked after loading", async () => {
  open();
  await start();
  vi.mocked(verifyMixSource).mockRejectedValueOnce(Error("Revoked"));
  fireEvent.click(button("Open scene"));
  await screen.findByText(/Recording unavailable/);
  expect(screen.queryByText("猫。")).toBeNull();
  expect(browser.paused).toBe(true);
  expect(file.revoke).toHaveBeenCalledOnce();
});

it("keeps the storage warning until progress can be saved", async () => {
  const prior = localStorage.getItem(key);
  open();
  await screen.findByRole("slider");
  const write = vi.spyOn(Storage.prototype, "setItem");
  try {
    write.mockImplementationOnce(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    fireEvent.change(seek(), { target: { value: "1000" } });
    expect(screen.getByText(/No room to store/)).toBeTruthy();
    expect(localStorage.getItem(key)).toBe(prior);
    await start();
    expect(screen.getByText(/No room to store/)).toBeTruthy();
    fireEvent.change(seek(), { target: { value: "1500" } });
    expect(screen.queryByText(/No room to store/)).toBeNull();
    expect(JSON.parse(localStorage.getItem(key)!).position.offset).toBe(1500);
  } finally {
    write.mockRestore();
  }
});

it("gives an offline next step with no usable recording", async () => {
  localStorage.clear();
  vi.mocked(copies).mockResolvedValue({ ready: [], failed: 1 });
  open();
  await screen.findByText(/unavailable downloads/);
  fireEvent.click(button("Build mix"));
  expect((await screen.findByRole("alert")).textContent).toMatch(
    /Download .*dialogue/i,
  );
  expect(watchReviewRequest).not.toHaveBeenCalled();
  expect(openMixSource).not.toHaveBeenCalled();
});

it("skips a missing source without trying to stream it", async () => {
  restore([{ ...clip, source: "0" }, next]);
  open();
  await screen.findByText(/Recording unavailable/);
  expect(openMixSource).not.toHaveBeenCalled();
  fireEvent.click(button("Skip"));
  await start();
  expect(browser.currentTime).toBe(5);
  expect(openMixSource).toHaveBeenCalledOnce();
});

it("ignores a damaged saved mix and allows rebuilding offline", async () => {
  restore([{ ...clip, start: -100 }]);
  open();
  await waitFor(() =>
    expect(button("Build mix").hasAttribute("disabled")).toBe(false),
  );
  expect(openMixSource).not.toHaveBeenCalled();
  fireEvent.click(button("Build mix"));
  expect(await screen.findByText("0:06 total · 0:00 saved")).toBeTruthy();
  expect(watchReviewRequest).not.toHaveBeenCalled();
});
