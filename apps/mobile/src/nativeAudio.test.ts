import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  callback: null as null | ((s: any) => void),
  load: vi.fn().mockResolvedValue(undefined),
  play: vi.fn().mockResolvedValue(undefined),
  pause: vi.fn().mockResolvedValue(undefined),
  seek: vi.fn().mockResolvedValue(undefined),
  rate: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  stopCurrent: vi.fn().mockResolvedValue(undefined),
  boundary: vi.fn().mockResolvedValue(undefined),
  info: vi.fn().mockResolvedValue(undefined),
  sleep: vi.fn().mockResolvedValue(undefined),
  status: vi.fn(),
  remove: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  registerPlugin: () => ({
    ...mock,
    addListener: async (_e: string, cb: any) => {
      mock.callback = cb;
      return { remove: mock.remove };
    },
  }),
}));
import { nativeAudio, stopAccountPlayback } from "./nativeAudio";
beforeEach(() => vi.clearAllMocks());
it("waits for native readiness and the study clip seek", async () => {
  const audio = nativeAudio("file:///episode.m4a") as any;
  const sought = vi.fn(() => {
    audio.currentTime = 23.851;
  });
  const prepared = audio.prepareClipSeek(sought);
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledOnce());
  expect(sought).not.toHaveBeenCalled();
  const state = {
    id: audio.id,
    position: 120,
    duration: 300,
    ready: true,
    ended: false,
    playing: false,
  };
  mock.status.mockResolvedValueOnce({ ...state, position: 23.851 });
  mock.callback!(state);
  await prepared;
  expect(mock.seek).toHaveBeenCalledWith({ id: audio.id, position: 23.851 });
  expect(audio.currentTime).toBe(23.851);
  expect(mock.play).not.toHaveBeenCalled();
  audio.dispose();
});
it("ends native playback even when a new WebView has no player", () => {
  stopAccountPlayback();
  expect(mock.stopCurrent).toHaveBeenCalledOnce();
  expect(mock.load).not.toHaveBeenCalled();
});

it("recovers a replaced episode player when replaying a clip", async () => {
  const audio = nativeAudio("file:///episode.m4a") as any;
  mock.status.mockRejectedValueOnce(
    Object.assign(Error("Service retired"), { code: "PLAYER_UNAVAILABLE" }),
  );
  const clip = audio.prepareClipSeek(() => {
    audio.currentTime = 23.851;
  });
  const ready = (position: number) => ({
    id: audio.id,
    position,
    duration: 300,
    ready: true,
    ended: false,
    playing: false,
  });
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledTimes(1));
  mock.callback!(ready(100));
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledTimes(2));
  expect(mock.load.mock.calls[1][0].startMs).toBe(23851);
  mock.status.mockResolvedValueOnce(ready(23.851));
  mock.callback!(ready(23.851));
  await clip;
  expect(audio.currentTime).toBe(23.851);
  expect(mock.play).not.toHaveBeenCalled();
  audio.dispose();
});

it("releases a retained player that loads after sign-out", async () => {
  let finishLoad!: () => void;
  mock.load.mockImplementationOnce(
    () => new Promise<void>((resolve) => (finishLoad = resolve)),
  );
  const first = nativeAudio("file:///first.m4a", { keepAlive: true });
  first.load();
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledOnce());
  const { id } = mock.load.mock.calls[0][0];
  stopAccountPlayback();
  expect(mock.stopCurrent).toHaveBeenCalledOnce();
  const next = nativeAudio("file:///next.m4a", { keepAlive: true });
  expect(next).not.toBe(first);

  finishLoad();
  await vi.waitFor(() => expect(mock.stop).toHaveBeenCalledWith({ id }));
  expect(mock.rate).not.toHaveBeenCalled();
  expect(mock.remove).toHaveBeenCalledOnce();
  await expect(first.play()).rejects.toThrow("Playback was closed");
  first.load();
  expect(mock.load).toHaveBeenCalledOnce();
  stopAccountPlayback();
});

it("mounts an empty player without querying a playback session", async () => {
  const audio = nativeAudio("") as any;
  await audio.refresh();
  expect(mock.status).not.toHaveBeenCalled();
  expect(audio.paused).toBe(true);
  audio.dispose();
});

it("preserves the paused position when a service retires", async () => {
  const audio = nativeAudio("file:///episode.m4a", { keepAlive: true }) as any;
  mock.callback!({
    id: audio.id,
    position: 47,
    duration: 300,
    ready: true,
    playing: true,
    ended: false,
  });
  const pause = vi.fn();
  audio.addEventListener("pause", pause);
  mock.status.mockRejectedValueOnce(
    Object.assign(new Error("Service retired"), { code: "PLAYER_UNAVAILABLE" }),
  );
  await audio.refresh();
  expect(audio.paused).toBe(true);
  expect(audio.currentTime).toBe(47);
  expect(pause).toHaveBeenCalledOnce();
  expect(mock.play).not.toHaveBeenCalled();
  audio.dispose();
});

it("retains an episode player for a transcript remount", () => {
  const first = nativeAudio("file:///episode.m4a", { keepAlive: true });
  const remounted = nativeAudio("", { keepAlive: true });
  expect(remounted).toBe(first);
  (first as any).dispose();
});
it(
  "reconciles a remounted player with " + "the native service's live state",
  async () => {
    const audio = nativeAudio("file:///episode.m4a", {
      keepAlive: true,
    }) as any;
    const playing = vi.fn();
    audio.addEventListener("play", playing);
    mock.status.mockImplementationOnce(async ({ id }: { id: string }) => ({
      id,
      position: 47,
      duration: 300,
      ready: true,
      playing: true,
      ended: false,
    }));

    await audio.refresh();

    expect(mock.status).toHaveBeenCalledWith({ id: audio.id });
    expect(audio.paused).toBe(false);
    expect(audio.currentTime).toBe(47);
    expect(playing).toHaveBeenCalledOnce();
    audio.dispose();
  },
);
it(
  "keeps the native clipping contract " + "and ignores another players state",
  async () => {
    const audio = nativeAudio("file:///synthetic.m4a", {
      startMs: 2000,
      endMs: 5000,
    });
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const id = mock.load.mock.calls.at(-1)![0].id;
    expect(mock.load).toHaveBeenCalledWith({
      id,
      url: "file:///synthetic.m4a",
      startMs: 2000,
      endMs: 5000,
    });
    const end = vi.fn();
    audio.addEventListener("ended", end);
    const state = {
      id,
      position: 5,
      duration: 10,
      ready: true,
      playing: false,
      ended: true,
    };
    mock.callback!({ ...state, id: "other" });
    expect(audio.currentTime).toBe(0);
    mock.callback!(state);
    mock.callback!(state);
    expect(audio.currentTime).toBe(5);
    expect(end).toHaveBeenCalledTimes(1);
    (audio as any).dispose();
    await Promise.resolve();
    expect(mock.stop).toHaveBeenCalledWith({ id });
    expect(mock.remove).toHaveBeenCalledOnce();
  },
);
it("keeps a seek from an ended handler across duplicate native reports", () => {
  const audio = nativeAudio("file:///episode.m4a") as any;
  const state = {
    id: audio.id,
    position: 14.6,
    duration: 30,
    ready: true,
    playing: false,
    ended: true,
  };
  const end = vi.fn(() => {
    audio.currentTime = 21.5;
  });
  audio.addEventListener("ended", end);
  mock.callback!(state);
  mock.callback!(state);
  expect(end).toHaveBeenCalledTimes(1);
  expect(audio.currentTime).toBe(21.5);
  expect(audio.ended).toBe(false);
  mock.callback!({ ...state, playing: true, ended: false, position: 21.5 });
  mock.callback!({ ...state, position: 23.5 });
  expect(end).toHaveBeenCalledTimes(2);
  audio.dispose();
});

it(
  "assigns each load a new generation so stale media cannot update a new " +
    "source",
  async () => {
    const audio = nativeAudio("file:///first.m4a");
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = mock.load.mock.calls.at(-1)![0].id;
    audio.src = "file:///second.m4a";
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = mock.load.mock.calls.at(-1)![0].id;
    expect(second).not.toBe(first);
    mock.callback!({
      id: first,
      position: 9,
      duration: 10,
      ready: true,
      playing: true,
      ended: false,
    });
    expect(audio.currentTime).toBe(0);
  },
);
it("cannot start a pending load after the view has unmounted", async () => {
  const audio = nativeAudio("file:///synthetic.m4a");
  audio.load();
  (audio as any).dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mock.load).not.toHaveBeenCalled();
});

it("forwards native sentence boundaries and sleep deadlines", async () => {
  const audio = nativeAudio("file:///synthetic.m4a") as any;
  audio.setPlaybackBoundary(4000);
  audio.setSleepDeadline(123456);
  expect(mock.boundary).toHaveBeenCalledWith({ id: audio.id, endMs: 4000 });
  expect(mock.sleep).toHaveBeenCalledWith({ id: audio.id, deadline: 123456 });
  audio.setPlaybackBoundary(null);
  audio.setSleepDeadline(null);
  expect(mock.boundary).toHaveBeenLastCalledWith({ id: audio.id, endMs: -1 });
  expect(mock.sleep).toHaveBeenLastCalledWith({ id: audio.id, deadline: -1 });
});
it("queues an early Play until native decoding is ready", async () => {
  const audio = nativeAudio("file:///synthetic.m4a");
  audio.load();
  const pending = audio.play();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mock.play).not.toHaveBeenCalled();
  const id = mock.load.mock.calls.at(-1)![0].id;
  mock.callback!({
    id,
    position: 0,
    duration: 10,
    ready: true,
    playing: false,
    ended: false,
  });
  await pending;
  expect(mock.play).toHaveBeenCalledWith({ id });
});
it("keeps episode metadata across a pending native load", async () => {
  const audio = nativeAudio("file:///synthetic.m4a") as any;
  audio.setMediaInfo({ title: "Episode 2", lineStartsMs: [1000, 3000] });
  audio.load();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mock.info).toHaveBeenLastCalledWith({
    id: mock.load.mock.calls.at(-1)![0].id,
    title: "Episode 2",
    lineStartsMs: [1000, 3000],
  });
});
it(
  "restarts an ended clip at its start " + "but respects an explicit seek",
  async () => {
    const audio = nativeAudio("file:///synthetic.m4a", {
      startMs: 2000,
      endMs: 5000,
    });
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const id = mock.load.mock.calls.at(-1)![0].id;
    const state = {
      id,
      position: 5,
      duration: 10,
      ready: true,
      playing: false,
      ended: true,
    };
    mock.callback!(state);
    await audio.play();
    expect(mock.seek).toHaveBeenLastCalledWith({ id, position: 2 });
    mock.callback!(state);
    audio.currentTime = 3;
    await audio.play();
    expect(mock.seek).toHaveBeenLastCalledWith({ id, position: 3 });
  },
);

it(
  "recovers a retired Android service at the paused position without " +
    "rearming an expired timer",
  async () => {
    const audio = nativeAudio("file:///synthetic.m4a", { endMs: 5000 }) as any;
    audio.setMediaInfo({ title: "Episode", lineStartsMs: [2000] });
    audio.playbackRate = 1.25;
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const oldId = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id: oldId,
      position: 300.359,
      duration: 420,
      ready: true,
      playing: false,
      ended: false,
    });
    audio.setSleepDeadline(null);
    audio.setPlaybackBoundary(null);
    mock.sleep.mockClear();
    mock.play.mockRejectedValueOnce(
      Object.assign(new Error("Service retired"), {
        code: "PLAYER_UNAVAILABLE",
      }),
    );
    const resumed = audio.play();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const loaded = mock.load.mock.calls.at(-1)![0];
    expect(loaded.id).not.toBe(oldId);
    expect(loaded.startMs).toBe(300359);
    expect(loaded.endMs).toBeUndefined();
    expect(mock.play).toHaveBeenCalledTimes(1);
    mock.callback!({
      id: loaded.id,
      position: 300.359,
      duration: 420,
      ready: true,
      playing: false,
      ended: false,
    });
    await resumed;
    expect(mock.play).toHaveBeenLastCalledWith({ id: loaded.id });
    expect(mock.info).toHaveBeenLastCalledWith({
      id: loaded.id,
      title: "Episode",
      lineStartsMs: [2000],
    });
    expect(mock.rate).toHaveBeenLastCalledWith({ id: loaded.id, value: 1.25 });
    expect(mock.sleep).not.toHaveBeenCalled();
  },
);

it(
  "does not resume a retired service " + "if the user pauses while it reloads",
  async () => {
    const audio = nativeAudio("file:///synthetic.m4a");
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const oldId = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id: oldId,
      position: 300,
      duration: 420,
      ready: true,
      playing: false,
      ended: false,
    });
    mock.play.mockRejectedValueOnce(
      Object.assign(new Error("Service retired"), {
        code: "PLAYER_UNAVAILABLE",
      }),
    );
    const resumed = audio.play();
    const rejected = expect(resumed).rejects.toMatchObject({
      name: "AbortError",
      message: "Playback was cancelled",
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    audio.pause();
    const newId = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id: newId,
      position: 300,
      duration: 420,
      ready: true,
      playing: false,
      ended: false,
    });
    await rejected;
    expect(mock.play).toHaveBeenCalledTimes(1);
  },
);

it(
  "does not take over another native " +
    "player when its recording was replaced",
  async () => {
    const audio = nativeAudio("file:///synthetic.m4a");
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const id = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id,
      position: 10,
      duration: 420,
      ready: true,
      playing: false,
      ended: false,
    });
    mock.play.mockRejectedValueOnce(
      Object.assign(new Error("Replaced"), { code: "PLAYER_REPLACED" }),
    );
    await expect(audio.play()).rejects.toThrow("Replaced");
    expect(mock.load).toHaveBeenCalledTimes(1);
  },
);
