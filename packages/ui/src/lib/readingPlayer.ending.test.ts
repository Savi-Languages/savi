import { AudioStub, sentences } from "./readingPlayer.testFixtures";
import { describe, it, expect, vi } from "vitest";
import { ReadingPlayer } from "./readingPlayer";

describe("local audiobook end", () => {
  it("rewinds from the end without requesting a byte past EOF", async () => {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:reading-test",
      duration: 12,
    });
    let seconds = 0;
    Object.defineProperty(audio, "currentTime", {
      get: () => seconds,
      set: (value: number) => {
        if (value >= audio.duration) throw Error("Invalid blob byte range");
        seconds = value;
      },
    });
    const ended = vi.fn();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
      undefined,
      0,
      ended,
    );
    try {
      p.tick();
      await p.play();
      p.seek(12000);
      p.tick();
      expect(p.snapshot()).toMatchObject({ timeMs: 12000, playing: false });
      expect(audio.paused).toBe(true);
      p.seek(p.snapshot().timeMs - 10000);
      await p.play();
      expect(audio.currentTime).toBe(2);
      p.seek(15000);
      await p.replay();
      expect(audio.currentTime).toBe(3.65);
      p.seek(12000);
      await p.play();
      expect(p.snapshot()).toMatchObject({ timeMs: 0, playing: true });
      expect(ended).not.toHaveBeenCalled();
    } finally {
      p.dispose();
    }
  });

  it("still forwards an exact-end seek to native playback", () => {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:reading-test",
      setPlaybackBoundary: vi.fn(),
    });
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.seek(20000);
      expect(audio.currentTime).toBe(20);
    } finally {
      p.dispose();
    }
  });
});
it("rewinds from the decoder between timeupdate events", () => {
  const audio = new AudioStub();
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, []);
  try {
    audio.currentTime = 13.5;
    expect(player.snapshot().timeMs).toBe(0);
    player.seekBy(-10000);
    expect(audio.currentTime).toBe(3.5);
    player.seekBy(-10000);
    expect(audio.currentTime).toBe(0);
  } finally {
    player.dispose();
  }
});
it("studies the last cue when audio ends between milliseconds", async () => {
  const audio = new AudioStub();
  audio.duration = 3.71575;
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "Last sentence", startMs: 0, endMs: 3716 },
  ]);
  try {
    player.setIntensive(true);
    await player.play();
    audio.currentTime = audio.duration;
    audio.paused = audio.ended = true;
    audio.dispatchEvent(new Event("ended"));
    expect(player.snapshot()).toMatchObject({ active: 0, waiting: true });
    expect(audio.currentTime).toBe(audio.duration);
    await player.play();
    expect(player.snapshot().waiting).toBe(false);
    expect(audio.paused).toBe(true);
  } finally {
    player.dispose();
  }
});

describe("reading audio", () => {
  it("clamps an old bookmark once a shorter replacement has loaded", () => {
    const audio = Object.assign(new AudioStub(), {
      readyState: 4,
      duration: 0,
      seekable: { length: 1, start: () => 0, end: () => 3 },
      buffered: { length: 1, start: () => 0, end: () => 3 },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      expect(player.positionRestored).toBe(false);
      audio.duration = 3;
      audio.dispatchEvent(new Event("durationchange"));
      expect(player.snapshot().timeMs).toBe(3000);
      expect(player.positionRestored).toBe(true);
    } finally {
      player.dispose();
    }
  });
});

it("continues untimed audio after the final aligned sentence", async () => {
  const audio = new AudioStub();
  const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "A", startMs: 0, endMs: 1000 },
  ]);
  p.setIntensive(true);
  await p.play();
  audio.currentTime = 1.2;
  p.tick();
  expect(audio.paused).toBe(true);
  await p.play();
  expect(audio.paused).toBe(false);
  expect(audio.currentTime).toBe(1.2);
  p.dispose();
});
it(
  "finishes intensive listening at the end of the file without restarting " +
    "audio",
  async () => {
    const audio = new AudioStub();
    audio.duration = 1;
    const p = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
      { text: "A", startMs: 0, endMs: 1000 },
    ]);
    p.setIntensive(true);
    await p.play();
    audio.currentTime = 1;
    p.tick();
    await p.play();
    expect(audio.paused).toBe(true);
    expect(p.snapshot().waiting).toBe(false);
    p.dispose();
  },
);

describe("local audiobook end", () => {
  function localAudio() {
    const audio = Object.assign(new AudioStub(), {
      src: "blob:reading-test",
      duration: 12,
      readyState: 1,
    });
    let seconds = 0;
    // WebKit requests bytes starting past the last byte on an exact-end seek.
    Object.defineProperty(audio, "currentTime", {
      get: () => seconds,
      set: (value: number) => {
        if (value >= audio.duration) throw Error("Invalid blob byte range");
        seconds = value;
      },
    });
    return audio;
  }

  it("rewinds ten seconds from the end without reading past it", async () => {
    const audio = localAudio();
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.tick();
      await p.play();
      p.seek(12000);
      p.tick();
      expect(p.snapshot()).toMatchObject({ timeMs: 12000, playing: false });
      expect(audio.paused).toBe(true);
      p.seek(p.snapshot().timeMs - 10000);
      await p.play();
      expect(audio.currentTime).toBe(2);
      expect(p.snapshot()).toMatchObject({ timeMs: 2000, playing: true });
    } finally {
      p.dispose();
    }
  });

  it("restores a completed book and restarts on explicit play", async () => {
    const audio = localAudio();
    audio.readyState = 0;
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
      undefined,
      12000,
    );
    try {
      audio.readyState = 1;
      p.tick();
      expect(p.snapshot().timeMs).toBe(12000);
      await p.play();
      expect(p.snapshot()).toMatchObject({ timeMs: 0, playing: true });
    } finally {
      p.dispose();
    }
  });

  it("seeks before metadata and replays the last passage", async () => {
    const audio = localAudio();
    audio.readyState = 0;
    const p = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      p.seek(15000);
      audio.readyState = 1;
      p.tick();
      expect(p.snapshot().timeMs).toBe(12000);
      await p.replay();
      expect(audio.currentTime).toBe(3.65);
      expect(p.snapshot().playing).toBe(true);
    } finally {
      p.dispose();
    }
  });
});

it("keeps saved progress through early ticks and metadata delivery", () => {
  const audio = Object.assign(new AudioStub(), { readyState: 0 });
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
    undefined,
    4500,
  );
  const positions: number[] = [];
  player.subscribe(() => positions.push(player.snapshot().timeMs));
  player.tick();
  expect(player.snapshot().timeMs).toBe(4500);
  audio.readyState = 1;
  audio.dispatchEvent(new Event("loadedmetadata"));
  expect(audio.currentTime).toBe(4.5);
  expect(positions).not.toContain(0);
  player.seek(0);
  audio.dispatchEvent(new Event("loadedmetadata"));
  expect(audio.currentTime).toBe(0);
  player.dispose();
});

it.each([
  { slow: false, previous: false },
  { slow: true, previous: false },
  { slow: false, previous: true },
])("targets saved time before metadata %o", async ({ slow, previous }) => {
  const audio = Object.assign(new AudioStub(), {
    readyState: 0,
    setPlaybackBoundary: vi.fn(),
  });
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
    undefined,
    4500,
  );
  await player.replay(slow, previous);
  audio.currentTime = 0;
  audio.readyState = 1;
  audio.dispatchEvent(new Event("loadedmetadata"));
  expect(audio.currentTime).toBe(previous ? 0.65 : 3.65);
  expect(audio.playbackRate).toBe(slow ? 0.5 : 1);
  expect(audio.setPlaybackBoundary).toHaveBeenLastCalledWith(
    previous ? 3200 : 7200,
  );
  player.dispose();
});

it("avoids playing the start for a clip beyond a short file", async () => {
  const audio = Object.assign(new AudioStub(), {
    src: "blob:short",
    duration: 5,
    readyState: 1,
  });
  const play = vi.spyOn(audio, "play");
  const player = new ReadingPlayer(
    audio as unknown as HTMLAudioElement,
    sentences,
  );
  try {
    await expect(player.clip(8000, 9000)).rejects.toThrow(
      "outside this audiobook",
    );
    expect(() => player.seekToAudio(8000)).toThrow("outside this audiobook");
    expect(play).not.toHaveBeenCalled();
    await player.clip(2000, 3000);
    expect(audio.currentTime).toBe(2);
    audio.currentTime = 3.1;
    player.tick();
    expect(audio.paused).toBe(true);
    expect(audio.currentTime).toBe(3);
  } finally {
    player.dispose();
  }
});

it("finishes intensive listening past an unreachable cue", async () => {
  const audio = Object.assign(new AudioStub(), {
    src: "blob:short",
    duration: 5,
    readyState: 1,
  });
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "First", startMs: 1000, endMs: 5000 },
    { text: "Beyond EOF", startMs: 8000, endMs: 9000 },
  ]);
  try {
    player.setIntensive(true);
    await player.play();
    audio.currentTime = 5;
    player.tick();
    expect(player.snapshot()).toMatchObject({ waiting: true, timeMs: 5000 });
    await player.play();
    expect(player.snapshot()).toMatchObject({
      waiting: false,
      timeMs: 5000,
      playing: false,
    });
    await player.play();
    expect(player.snapshot()).toMatchObject({ timeMs: 0, playing: true });
  } finally {
    player.dispose();
  }
});

it("plays the audio tail after studying the last overlapping cue", async () => {
  const audio = new AudioStub();
  const player = new ReadingPlayer(audio as unknown as HTMLAudioElement, [
    { text: "Long cue", startMs: 0, endMs: 10000 },
    { text: "Nested cue", startMs: 2000, endMs: 4000 },
  ]);
  try {
    player.setIntensive(true);
    await player.play();
    audio.currentTime = 10;
    player.tick();
    expect(player.snapshot().active).toBe(0);
    await player.play();
    audio.currentTime = 4.2;
    player.tick();
    expect(player.snapshot()).toMatchObject({ active: 1, waiting: true });
    await player.play();
    audio.currentTime = 10.1;
    player.tick();
    expect(player.snapshot()).toMatchObject({ playing: true, waiting: false });
  } finally {
    player.dispose();
  }
});
