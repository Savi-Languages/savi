import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  callback: null as null | ((s: any) => void),
  load: vi.fn().mockResolvedValue(undefined),
  play: vi.fn().mockResolvedValue(undefined),
  pause: vi.fn().mockResolvedValue(undefined),
  seek: vi.fn().mockResolvedValue(undefined),
  rate: vi.fn().mockResolvedValue(undefined),
  stop: vi.fn().mockResolvedValue(undefined),
  boundary: vi.fn().mockResolvedValue(undefined),
  info: vi.fn().mockResolvedValue(undefined),
  queue: vi.fn().mockResolvedValue(undefined),
  sleep: vi.fn().mockResolvedValue(undefined),
  checkpoint: vi.fn().mockResolvedValue({ found: false, positionMs: 0 }),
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
import { nativeAudio } from "./nativeAudio";
beforeEach(() => vi.clearAllMocks());

it(
  "claims word accounting only after " +
    "native confirms this player owns cues",
  () => {
    const audio = nativeAudio("file:///heard.m4a", {
      resumeOwner: "alice",
      resumeEpisodeId: "heard-episode",
    }) as any;
    expect(audio.ownsHeard()).toBe(false);
    mock.callback!({ id: "another-player", heardTracking: true });
    expect(audio.ownsHeard()).toBe(false);
    mock.callback!({
      id: audio.id,
      episodeId: "previous-episode",
      position: 0,
      duration: 10,
      playing: false,
      ready: true,
      ended: false,
      heardTracking: true,
    });
    expect(audio.ownsHeard()).toBe(false);
    mock.callback!({
      id: audio.id,
      episodeId: "heard-episode",
      position: 0,
      duration: 10,
      playing: false,
      ready: true,
      ended: false,
      heardTracking: true,
    });
    expect(audio.ownsHeard()).toBe(true);
    mock.callback!({
      id: audio.id,
      position: 0,
      duration: 10,
      playing: false,
      ready: true,
      ended: false,
    });
    expect(audio.ownsHeard()).toBe(false);
    audio.dispose();
  },
);

it(
  "uses the live system-resumed clock " + "before dispatching loadedmetadata",
  async () => {
    mock.checkpoint.mockResolvedValueOnce({ found: true, positionMs: 4000 });
    const audio = nativeAudio("file:///episode.m4a", {
      keepAlive: true,
      resumeOwner: "account-a",
      resumeEpisodeId: "episode-4",
    }) as any;
    let checkpoint: number | null = null;
    audio.addEventListener("loadedmetadata", () => {
      checkpoint = audio.resumeCheckpointMs();
    });
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    mock.callback!({
      id: audio.id,
      position: 6.125,
      duration: 60,
      playing: true,
      ready: true,
      ended: false,
      resumePositionMs: 6125,
    });
    expect(checkpoint).toBe(6125);
    expect(audio.paused).toBe(false);
    audio.dispose();
  },
);

it(
  "loads an account-scoped native " + "checkpoint after a cold app start",
  async () => {
    mock.checkpoint.mockResolvedValueOnce({ found: true, positionMs: 300_359 });
    const audio = nativeAudio("file:///episode.m4a", {
      keepAlive: true,
      resumeOwner: "account-a",
      resumeEpisodeId: "episode-4",
    }) as any;

    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(mock.checkpoint).toHaveBeenCalledWith({
      owner: "account-a",
      episodeId: "episode-4",
    });
    expect(mock.load).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "file:///episode.m4a",
        startMs: 300_359,
        owner: "account-a",
        episodeId: "episode-4",
      }),
    );
    expect(audio.resumeCheckpointMs()).toBe(300_359);
    audio.dispose();
  },
);
it(
  "reloads a retained recording when " + "its account checkpoint owner changes",
  () => {
    const audio = nativeAudio("file:///episode.m4a", {
      keepAlive: true,
      resumeOwner: "account-a",
      resumeEpisodeId: "episode-4",
    }) as any;
    audio.load();

    audio.setResumeIdentity("account-b", "episode-4");

    expect(audio.src).toBe("");
    audio.dispose();
  },
);
it("retains an episode player for a transcript remount", () => {
  const first = nativeAudio("file:///episode.m4a", { keepAlive: true });
  const remounted = nativeAudio("", { keepAlive: true });
  expect(remounted).toBe(first);
  (first as any).dispose();
});
it(
  "restores the retained episode paused at its exact position after Reader " +
    "audio closes",
  async () => {
    const episode = nativeAudio("file:///episode.m4a", {
      keepAlive: true,
    }) as any;
    episode.setMediaInfo({
      title: "Episode 4",
      episodeId: "episode-4",
      lineStartsMs: [0, 20_000],
    });
    episode.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const episodeId = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id: episodeId,
      episodeId: "episode-4",
      position: 47.125,
      duration: 300,
      ready: true,
      playing: false,
      ended: false,
    });

    const reader = nativeAudio("file:///reader.m4a") as any;
    expect(mock.pause).toHaveBeenLastCalledWith({ id: episodeId });
    reader.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const readerId = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id: readerId,
      position: 3,
      duration: 30,
      ready: true,
      playing: false,
      ended: false,
    });
    reader.dispose();
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const restored = mock.load.mock.calls.at(-1)![0];
    expect(restored).toMatchObject({
      url: "file:///episode.m4a",
      startMs: 47_125,
    });
    expect(mock.info).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: restored.id,
        title: "Episode 4",
        episodeId: "episode-4",
      }),
    );
    expect(mock.play).not.toHaveBeenCalledWith({ id: restored.id });
    episode.dispose();
  },
);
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
    const timeupdate = vi.fn();
    audio.addEventListener("timeupdate", timeupdate);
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
    expect(timeupdate).toHaveBeenCalledTimes(1);
    (audio as any).dispose();
    await Promise.resolve();
    // Transient disposal must release the clip without retiring the service
    // underneath the next Review replay. The physical Pixel reproduced that
    // race.
    expect(mock.stop).toHaveBeenCalledWith({ id, keepService: true });
    expect(mock.remove).toHaveBeenCalledOnce();
  },
);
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
it(
  "replaces an ended episode without stopping the foreground service " +
    "between loads",
  async () => {
    const audio = nativeAudio("file:///first.m4a");
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const first = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id: first,
      position: 10,
      duration: 10,
      ready: true,
      playing: false,
      ended: true,
    });

    audio.src = "file:///second.m4a";
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const second = mock.load.mock.calls.at(-1)![0].id;

    expect(second).not.toBe(first);
    expect(mock.stop).not.toHaveBeenCalled();
    mock.callback!({
      id: second,
      position: 0,
      duration: 20,
      ready: true,
      playing: false,
      ended: false,
    });
    await audio.play();
    expect(mock.play).toHaveBeenLastCalledWith({ id: second });
    (audio as any).dispose();
  },
);
it(
  "adopts a successor advanced by the native service while the WebView was " +
    "frozen",
  async () => {
    const audio = nativeAudio("file:///first.m4a", {
      keepAlive: true,
      resumeOwner: "account-a",
      resumeEpisodeId: "episode-1",
    }) as any;
    audio.setMediaInfo({
      title: "Episode 1",
      episodeId: "episode-1",
      lineStartsMs: [],
    });
    audio.load();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const id = mock.load.mock.calls.at(-1)![0].id;
    mock.callback!({
      id,
      episodeId: "episode-1",
      position: 8,
      duration: 10,
      ready: true,
      playing: true,
      ended: false,
    });
    let changedAt = -1;
    const changed = vi.fn(() => {
      changedAt = audio.currentTime;
    });
    audio.addEventListener("trackchange", changed);

    await audio.queueNext("file:///second.m4a", {
      title: "Episode 2",
      episodeId: "episode-2",
      lineStartsMs: [],
    });
    expect(mock.queue).toHaveBeenCalledWith({
      id,
      url: "file:///second.m4a",
      title: "Episode 2",
      episodeId: "episode-2",
      lineStartsMs: [],
    });

    mock.callback!({
      id,
      episodeId: "episode-2",
      position: 1,
      duration: 20,
      ready: true,
      playing: true,
      ended: false,
    });
    expect(changed).toHaveBeenCalledOnce();
    // The event sees the successor's state, rather than the completed source's
    // final clock, before React changes the keyed PlayerView.
    expect(changedAt).toBe(1);
    expect(audio.src).toBe("file:///second.m4a");
    expect(audio.currentTime).toBe(1);
    // The keyed React view now adopts the successor. This must not invalidate
    // the source, restart it at zero, or leave it paused waiting for metadata.
    audio.setResumeIdentity("account-a", "episode-2");
    expect(audio.src).toBe("file:///second.m4a");
    expect(audio.paused).toBe(false);
    expect(mock.load).toHaveBeenCalledTimes(1);
    audio.setResumeIdentity("account-b", "episode-2");
    expect(audio.src).toBe("");
    audio.dispose();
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
    const audio = nativeAudio("file:///synthetic.m4a") as any;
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
    const rejected = expect(resumed).rejects.toThrow("Playback was cancelled");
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
