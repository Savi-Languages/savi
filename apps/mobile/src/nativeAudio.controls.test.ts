import { mock } from "./nativeAudio.testFixtures";
import { expect, it, vi } from "vitest";
import { nativeAudio } from "./nativeAudio";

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

it("allows replay and recovers from a failed clip pause", async () => {
  const audio = nativeAudio("file:///synthetic.m4a", { endMs: 5000 });
  audio.load();
  await vi.waitFor(() => expect(mock.load).toHaveBeenCalledOnce());
  const id = mock.load.mock.calls[0][0].id;
  const state = {
    id,
    position: 2,
    duration: 10,
    ready: true,
    playing: true,
    ended: false,
  };
  mock.callback!(state);
  audio.pause();
  await audio.play();
  mock.callback!({ ...state, position: 2.1 });
  expect(audio.paused).toBe(false);
  expect(audio.currentTime).toBe(2.1);
  mock.pause.mockRejectedValueOnce(new Error("Pause failed"));
  mock.status.mockResolvedValueOnce({ ...state, position: 2.3 });
  audio.pause();
  expect(audio.paused).toBe(true);
  await vi.waitFor(() => expect(audio.paused).toBe(false));
  expect(audio.currentTime).toBe(2.3);
  (audio as any).dispose();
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
