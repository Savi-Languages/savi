import { mock } from "./nativeAudio.testFixtures";
import { expect, it, vi } from "vitest";
import { nativeAudio, stopAccountPlayback } from "./nativeAudio";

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

it("ends native playback even when a new WebView has no player", () => {
  stopAccountPlayback();
  expect(mock.stopCurrent).toHaveBeenCalledOnce();
  expect(mock.load).not.toHaveBeenCalled();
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
