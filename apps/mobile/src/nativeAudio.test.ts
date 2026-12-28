import { beforeEach, expect, it, vi } from "vitest";
const mock = vi.hoisted(() => ({
  callback: null as null | ((s: any) => void),
  load: vi.fn().mockResolvedValue(undefined),
  play: vi.fn().mockResolvedValue(undefined),
  pause: vi.fn().mockResolvedValue(undefined),
  seek: vi.fn().mockResolvedValue(undefined),
  rate: vi.fn().mockResolvedValue(undefined),
  stopCurrent: vi.fn().mockResolvedValue(undefined),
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
import { nativeAudio, stopAccountPlayback } from "./nativeAudio";
beforeEach(() => {
  vi.clearAllMocks();
  mock.status.mockReset();
});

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
    mock.status.mockRejectedValueOnce({ code: "PLAYER_UNAVAILABLE" });
    await audio.refresh();
    expect(audio.paused).toBe(true);
    expect(audio.currentTime).toBe(47);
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
    await audio.queueNext("file:///next", {
      title: "Next",
      episodeId: "next",
      lineStartsMs: [],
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
    expect(mock.queue).toHaveBeenCalledTimes(2);
    expect(mock.queue).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: loaded.id, episodeId: "next" }),
    );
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

it("handles refresh without a live playback service", async () => {
  const audio = nativeAudio("", { keepAlive: true }) as any;
  try {
    mock.status.mockRejectedValueOnce(
      Object.assign(Error("Unavailable"), { code: "PLAYER_UNAVAILABLE" }),
    );
    await expect(audio.refresh()).resolves.toBeUndefined();
    expect(audio.paused).toBe(true);
  } finally {
    audio.dispose();
  }
});

it("drops retained playback at the account boundary", async () => {
  const { releaseEpisodeAudio } = await import("./nativeAudio");
  const a = nativeAudio("", { keepAlive: true });
  mock.stop.mockClear();
  releaseEpisodeAudio();
  expect(mock.stop).toHaveBeenCalledOnce();
  const b = nativeAudio("", { keepAlive: true });
  expect(b).not.toBe(a);
  releaseEpisodeAudio();
});

it("defers destination metadata until its source is accepted", async () => {
  const audio = nativeAudio("file:///a", {
    resumeOwner: "owner",
    resumeEpisodeId: "a",
  }) as any;
  audio.load();
  await audio.loading;
  audio.setResumeIdentity("owner", "b");
  audio.setMediaInfo({ episodeId: "b", title: "B", lineStartsMs: [] });
  expect(mock.info).not.toHaveBeenCalled();
  mock.checkpoint.mockResolvedValueOnce({ found: true, positionMs: 90000 });
  audio.src = "file:///b";
  audio.load();
  await audio.loading;
  expect(mock.load).toHaveBeenLastCalledWith(
    expect.objectContaining({ episodeId: "b", startMs: 90000 }),
  );
  expect(mock.info).toHaveBeenCalledWith(
    expect.objectContaining({ id: audio.id, episodeId: "b" }),
  );
  audio.dispose();
});

it("withdraws a staged successor and cancels pending work", async () => {
  const audio = nativeAudio("file:///a") as any;
  audio.load();
  const info = { episodeId: "b", title: "B", lineStartsMs: [] };
  await audio.queueNext("file:///b", info);
  const pending = audio.queueNext("file:///c", { ...info, episodeId: "c" });
  await audio.clearNext();
  await pending;
  expect(mock.queue).toHaveBeenCalledTimes(2);
  expect(mock.queue).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: audio.id, url: "" }),
  );
  expect(audio.queued).toBeNull();
  audio.dispose();
});

async function stagedAudio() {
  const audio = nativeAudio("file:///a", {
    resumeOwner: "owner",
    resumeEpisodeId: "a",
  }) as any;
  audio.load();
  await audio.queueNext("file:///b", {
    title: "B",
    episodeId: "b",
    lineStartsMs: [],
  });
  return audio;
}

function playing(id: string, episodeId: string) {
  return {
    id,
    episodeId,
    position: 5,
    duration: 500,
    ready: true,
    playing: true,
    ended: false,
  };
}

it("ignores a stale foreground read after a newer native pause", async () => {
  const audio = await stagedAudio();
  const prior = playing(audio.id, "a");
  mock.callback!(prior);
  mock.status.mockResolvedValueOnce(prior);
  const pending = audio.refresh();
  mock.callback!({ ...prior, playing: false, position: 24 });
  await pending;
  expect(audio.paused).toBe(true);
  expect(audio.currentTime).toBe(24);
  audio.dispose();
});

it("reserves a missed successor end for the view adopting it", async () => {
  const audio = await stagedAudio();
  const ended = vi.fn();
  const changed = vi.fn();
  audio.addEventListener("ended", ended);
  audio.addEventListener("trackchange", changed);
  const state = {
    ...playing(audio.id, "b"),
    position: 500,
    playing: false,
    ended: true,
  };
  mock.status.mockResolvedValueOnce(state);
  await audio.refresh();
  mock.callback!(state);
  expect(changed).toHaveBeenCalledOnce();
  expect(ended).not.toHaveBeenCalled();
  expect(audio.ended).toBe(true);
  audio.dispose();
});

it("leaves an ended episode at EOF for native Play to advance", async () => {
  const audio = await stagedAudio();
  mock.callback!({
    ...playing(audio.id, "a"),
    position: 500,
    playing: false,
    ended: true,
  });
  await audio.play();
  expect(mock.seek).not.toHaveBeenCalled();
  expect(mock.play).toHaveBeenCalledWith({ id: audio.id });
  audio.dispose();
});

it("keeps EOF while a known successor is still downloading", async () => {
  const audio = await stagedAudio();
  await audio.clearNext();
  audio.setMediaInfo({
    episodeId: "a",
    title: "A",
    lineStartsMs: [],
    hasSuccessor: true,
  });
  mock.callback!({
    ...playing(audio.id, "a"),
    position: 500,
    playing: false,
    ended: true,
  });
  await audio.play();
  expect(mock.seek).not.toHaveBeenCalled();
  expect(mock.play).toHaveBeenCalledWith({ id: audio.id });
  audio.dispose();
});

it("does not restore a withdrawn successor during reload", async () => {
  const audio = await stagedAudio();
  let finish!: () => void;
  mock.queue.mockReturnValueOnce(
    new Promise<void>((resolve) => (finish = resolve)),
  );
  const clearing = audio.clearNext();
  audio.load(5000, true);
  finish();
  await clearing;
  await audio.loading;
  expect(audio.queued).toBeNull();
  expect(mock.queue).toHaveBeenCalledTimes(2);
  audio.dispose();
});

it("adopts a native handoff that won the cancellation race", async () => {
  const audio = await stagedAudio();
  const changed = vi.fn();
  audio.addEventListener("trackchange", changed);
  mock.queue.mockResolvedValueOnce(playing(audio.id, "b"));
  const clearing = audio.clearNext();
  const replacement = audio.queueNext("file:///c", {
    title: "C",
    episodeId: "c",
    lineStartsMs: [],
  });
  await Promise.all([clearing, replacement]);
  mock.callback!(playing(audio.id, "b"));
  expect(changed).toHaveBeenCalledTimes(1);
  expect(audio.src).toBe("file:///b");
  expect(audio.currentTime).toBe(5);
  expect(audio.queued).toBeNull();
  audio.dispose();
});

it("ignores terminal callbacks across successive handoffs", async () => {
  const audio = await stagedAudio();
  const ended = vi.fn();
  audio.addEventListener("ended", ended);
  let finish!: (state: unknown) => void;
  mock.status.mockReturnValueOnce(new Promise((done) => (finish = done)));
  const pending = audio.refresh();
  mock.callback!(playing(audio.id, "b"));
  const stale = {
    ...playing(audio.id, "a"),
    position: 499,
    playing: false,
    ended: true,
  };
  finish(stale);
  await pending;
  expect(audio.currentTime).toBe(5);
  await audio.queueNext("file:///c", {
    title: "C",
    episodeId: "c",
    lineStartsMs: [],
  });
  mock.callback!(playing(audio.id, "c"));
  mock.callback!({ ...stale, episodeId: "b" });
  expect(audio.src).toBe("file:///c");
  expect(audio.currentTime).toBe(5);
  expect(ended).not.toHaveBeenCalled();
  audio.dispose();
});

it("does not restore A over B while Reader is closing", async () => {
  vi.resetModules();
  const { nativeAudio } = await import("./nativeAudio");
  const episode = nativeAudio("file:///a", {
    keepAlive: true,
    resumeOwner: "user",
    resumeEpisodeId: "a",
  }) as any;
  const settle = () => new Promise((r) => setTimeout(r, 0));
  try {
    episode.load(47000);
    await settle();
    episode.currentTime = 47;
    const reader = nativeAudio("file:///reader") as any;
    reader.load();
    await settle();
    let finish!: () => void;
    mock.stop.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    reader.dispose();
    episode.setResumeIdentity("user", "b");
    episode.src = "file:///b";
    episode.load(2300);
    await settle();
    finish();
    await settle();
    await settle();
    const loads = mock.load.mock.calls
      .map((c) => c[0])
      .filter((c) => c.url === "file:///b");
    expect(loads.map((c) => c.startMs)).toEqual([2300]);
  } finally {
    episode.dispose();
  }
});

it("shares an armed timer only within one account", async () => {
  const audio = nativeAudio("file:///a", {
    keepAlive: true,
    resumeOwner: "alice",
    resumeEpisodeId: "a",
  }) as any;
  try {
    audio.load();
    const future = Date.now() + 300000;
    audio.setSleepDeadline(future);
    audio.setResumeIdentity("alice", "b");
    expect(audio.retainedSleepDeadline()).toBe(future);
    audio.setResumeIdentity("bob", "b");
    expect(audio.retainedSleepDeadline()).toBeNull();
  } finally {
    audio.dispose();
  }
});

it("does not reapply an expired timer after a service reload", async () => {
  const audio = nativeAudio("file:///a", { keepAlive: true }) as any;
  try {
    audio.setSleepDeadline(Date.now() - 1000);
    mock.sleep.mockClear();
    audio.load();
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.rate).toHaveBeenCalled();
    expect(mock.sleep).not.toHaveBeenCalled();
    expect(audio.retainedSleepDeadline()).toBeNull();
  } finally {
    audio.dispose();
  }
});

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

it("holds play for an outstanding seek and cancels it on pause", async () => {
  const audio = nativeAudio("file:///episode.m4a") as any;
  audio.load();
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledOnce());
  mock.callback!({
    id: audio.id,
    position: 0,
    duration: 200,
    ready: true,
    playing: false,
    ended: false,
  });
  let release!: () => void;
  mock.seek.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  audio.currentTime = 23;
  const pending = audio.play();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mock.play).not.toHaveBeenCalled();
  audio.pause();
  release();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(mock.play).not.toHaveBeenCalled();
  audio.dispose();
});
