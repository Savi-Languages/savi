import { mock } from "./nativeAudio.testFixtures";
import { expect, it, vi } from "vitest";
import { nativeAudio } from "./nativeAudio";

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
