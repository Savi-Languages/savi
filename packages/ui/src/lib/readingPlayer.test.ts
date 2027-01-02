import { AudioStub, sentences } from "./readingPlayer.testFixtures";
import { describe, it, expect, vi } from "vitest";
import { ReadingPlayer } from "./readingPlayer";

describe("resume before audio metadata", () => {
  function setup(src = "https://example.test/episode.wav") {
    const audio = Object.assign(new AudioStub(), { src, readyState: 0 });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    const ready = vi.fn();
    const metadata = () => {
      audio.readyState = 1;
      audio.dispatchEvent(new Event("loadedmetadata"));
    };
    return { audio, player, ready, metadata };
  }

  it("starts at the saved position without seeking twice", async () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      expect(audio.currentTime).toBe(5);
      expect(ready).not.toHaveBeenCalled();
      await player.play();
      audio.currentTime = 5.012;
      metadata();
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(5.012);
      expect(player.snapshot()).toMatchObject({ timeMs: 5012, active: 1 });
      audio.currentTime = 8;
      metadata();
      expect(audio.currentTime).toBe(8);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it.each([0, 5000, 10000])(
    "keeps a playing stream ahead of %i ms when metadata arrives late",
    async (start) => {
      const { audio, player, ready, metadata } = setup();
      try {
        player.resumeAt(start, ready);
        await player.play();
        audio.currentTime = start / 1000 + 0.5;
        metadata();
        expect(audio.currentTime).toBe(start / 1000 + 0.5);
        expect(player.snapshot().timeMs).toBe(start + 500);
        expect(ready).toHaveBeenCalledOnce();
      } finally {
        player.dispose();
      }
    },
  );

  it("seeks a previously loaded stream back to its saved point", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      metadata();
      audio.currentTime = 8;
      audio.paused = false;
      player.resumeAt(5000, ready);
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("does not rewind the first samples on a fresh stream", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(0, ready);
      audio.currentTime = 0.003;
      metadata();
      expect(audio.currentTime).toBe(0.003);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("resumes past the last subtitle when metadata is already ready", () => {
    const { audio, player, ready } = setup();
    try {
      audio.readyState = 1;
      player.resumeAt(16200, ready);
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(16.2);
      expect(player.snapshot()).toMatchObject({
        timeMs: 16200,
        durationMs: 20000,
      });
    } finally {
      player.dispose();
    }
  });

  it("uses the current audio duration even between ticks", () => {
    const { audio, player } = setup();
    try {
      audio.duration = Number.NaN;
      player.seek(17000);
      expect(audio.currentTime).toBe(7);
      audio.duration = 19;
      player.seek(17000);
      expect(audio.currentTime).toBe(17);
      audio.duration = 15;
      player.seek(17000);
      expect(audio.currentTime).toBe(15);
    } finally {
      player.dispose();
    }
  });

  it("recovers a default start lost while loading", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      audio.currentTime = 0;
      metadata();
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("checkpoints a timeline seek while the audio is still loading", () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(1000, ready);
      expect(player.checkpointPositionMs).toBeUndefined();
      player.seek(5000);
      expect(player.positionRestored).toBe(false);
      expect(player.checkpointPositionMs).toBe(5000);

      audio.currentTime = 0;
      metadata();
      expect(player.positionRestored).toBe(true);
      expect(player.checkpointPositionMs).toBe(5000);
    } finally {
      player.dispose();
    }
  });

  it("allows a clip past the last cue when duration is zero", async () => {
    const { audio, player, metadata } = setup();
    try {
      audio.duration = 0;
      player.seek(17000);
      expect(audio.currentTime).toBe(7);
      await player.clip(8000, 9500);
      audio.duration = 12;
      metadata();
      expect(audio.currentTime).toBe(8);
      expect(player.snapshot().durationMs).toBe(12000);
      audio.currentTime = 9.5;
      player.tick();
      expect(audio.paused).toBe(true);
    } finally {
      player.dispose();
    }
  });

  it("keeps progress after an early passage tap", async () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      await player.playFromSentence(1);
      audio.currentTime = 4.4;
      metadata();
      expect(audio.currentTime).toBe(4.4);
      expect(player.snapshot().timeMs).toBe(4400);
    } finally {
      player.dispose();
    }
  });

  it("honors the last passage chosen during a slow resume", async () => {
    const { audio, player, ready, metadata } = setup();
    try {
      player.resumeAt(5000, ready);
      player.seek(2000);
      await player.playFromSentence(1);
      audio.currentTime = 0; // The stream lost its default start.
      metadata();
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(3.65);
      expect(player.snapshot()).toMatchObject({ timeMs: 3650, playing: true });
    } finally {
      player.dispose();
    }
  });

  it("keeps an early replay's speed and stop point on load", async () => {
    const { audio, player, metadata } = setup("blob:offline");
    try {
      player.resumeAt(5000, vi.fn());
      await player.clip(1000, 3000, true);
      metadata();
      expect(audio.currentTime).toBe(1);
      expect(audio.playbackRate).toBe(0.5);
      audio.currentTime = 3.01;
      audio.dispatchEvent(new Event("timeupdate"));
      expect(audio.paused).toBe(true);
      expect(audio.playbackRate).toBe(1);
      expect(audio.currentTime).toBe(3);
    } finally {
      player.dispose();
    }
  });

  it("leaves an unloaded blob alone and discards a late callback", () => {
    const { audio, player, ready, metadata } = setup("blob:offline");
    player.resumeAt(20000, ready);
    expect(audio.currentTime).toBe(0);
    player.dispose();
    metadata();
    expect(ready).not.toHaveBeenCalled();
    expect(audio.currentTime).toBe(0);
  });

  function rejectingSetup() {
    const { audio, player, ready, metadata } = setup();
    let seconds = 0;
    Object.defineProperty(audio, "currentTime", {
      get: () => seconds,
      set: (value: number) => {
        if (!audio.readyState) throw Error("Metadata required");
        seconds = value;
      },
    });
    return { audio, player, ready, metadata };
  }

  it("waits for metadata when the browser rejects an early seek", () => {
    const { audio, player, ready, metadata } = rejectingSetup();
    try {
      player.resumeAt(5000, ready);
      expect(ready).not.toHaveBeenCalled();
      metadata();
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });

  it("defers a rejected passage seek and keeps sentence mode", async () => {
    const { audio, player, ready, metadata } = rejectingSetup();
    try {
      player.setIntensive(true);
      player.resumeAt(1200, ready);
      await player.playFromSentence(1);
      metadata();
      expect(ready).toHaveBeenCalledOnce();
      expect(audio.currentTime).toBe(3.65);
      expect(audio.paused).toBe(false);
      audio.currentTime = 4.1;
      audio.dispatchEvent(new Event("timeupdate"));
      expect(audio.paused).toBe(false);
      audio.currentTime = 7.22;
      audio.dispatchEvent(new Event("timeupdate"));
      expect(audio.paused).toBe(true);
      expect(audio.currentTime).toBe(7.2);
    } finally {
      player.dispose();
    }
  });

  it("keeps native seeks behind metadata", () => {
    const { audio, player, ready, metadata } = setup();
    Object.assign(audio, { setPlaybackBoundary: vi.fn() });
    try {
      player.resumeAt(5000, ready);
      expect(audio.currentTime).toBe(0);
      metadata();
      expect(audio.currentTime).toBe(5);
      expect(ready).toHaveBeenCalledOnce();
    } finally {
      player.dispose();
    }
  });
});

describe("reading audio", () => {
  it.each([0, Number.NaN, Number.POSITIVE_INFINITY])(
    "keeps the known transcript duration when native duration is %s",
    (nativeDuration) => {
      const audio = new AudioStub();
      audio.duration = nativeDuration;
      const p = new ReadingPlayer(
        audio as unknown as HTMLAudioElement,
        sentences,
      );

      p.tick();

      expect(p.snapshot().durationMs).toBe(7000);
      p.dispose();
    },
  );

  it("settles a clip if WebKit lands late after pausing", async () => {
    const audio = new AudioStub();
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      await player.clip(1000, 1500);
      audio.currentTime = 1.6;
      player.tick();
      expect(audio.paused).toBe(true);
      expect(audio.currentTime).toBe(1.5);
      // The setter reports success before the decoder finishes seeking.
      audio.currentTime = 1.86;
      audio.dispatchEvent(new Event("seeked"));
      expect(player.snapshot().timeMs).toBe(1500);
      // A manual seek supersedes the previous clip's landing position.
      player.seek(5000);
      audio.dispatchEvent(new Event("seeked"));
      expect(audio.currentTime).toBe(5);
    } finally {
      player.dispose();
    }
  });

  it("publishes the restored time at a passage boundary", async () => {
    const audio = Object.assign(new AudioStub(), { readyState: 4 });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.setIntensive(true);
      await player.play();
      audio.currentTime = 3;
      player.tick();
      expect(player.snapshot().waiting).toBe(false);
      audio.currentTime = 3.2;
      player.tick();
      expect(player.snapshot().waiting).toBe(true);
      const resumed: number[] = [];
      player.subscribe(() => {
        const state = player.snapshot();
        if (player.positionRestored && !state.waiting)
          resumed.push(state.timeMs);
      });
      player.restorePosition(5500);
      expect(new Set(resumed)).toEqual(new Set([5500]));
    } finally {
      player.dispose();
    }
  });
  it("keeps the saved time until that range becomes seekable", () => {
    let end = 1;
    const audio = Object.assign(new AudioStub(), {
      readyState: 1,
      seekable: { length: 1, start: () => 0, end: () => end },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      expect(player.positionRestored).toBe(false);
      expect(audio.currentTime).toBe(0);
      end = 8;
      audio.dispatchEvent(new Event("progress"));
      expect(player.positionRestored).toBe(true);
      expect(player.snapshot().timeMs).toBe(5000);
      player.restorePosition(15_000);
      expect(player.positionRestored).toBe(false);
      player.seek(2000);
      end = 18;
      audio.dispatchEvent(new Event("canplay"));
      expect(player.snapshot().timeMs).toBe(2000);
    } finally {
      player.dispose();
    }
  });
  it("keeps the resume target through an optimistic browser seek", () => {
    const audio = Object.assign(new AudioStub(), {
      readyState: 4,
      seeking: false,
    });
    const attempts: number[] = [];
    let clock = 0;
    Object.defineProperty(audio, "currentTime", {
      get: () => clock,
      set: (target: number) => {
        clock = target;
        audio.seeking = true;
        attempts.push(target);
      },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      audio.dispatchEvent(new Event("canplay"));
      expect(player.positionRestored).toBe(false);
      expect(attempts).toEqual([5]);
      clock = 0.01;
      audio.seeking = false;
      audio.dispatchEvent(new Event("seeked"));
      expect(attempts).toEqual([5, 5]);
      expect(player.positionRestored).toBe(false);
      clock = 5.013;
      audio.seeking = false;
      audio.dispatchEvent(new Event("seeked"));
      expect(player.positionRestored).toBe(true);
      expect(player.snapshot().timeMs).toBe(5013);
    } finally {
      player.dispose();
    }
  });

  it("accepts a resume that advanced before the seek event arrived", () => {
    vi.useFakeTimers();
    const audio = Object.assign(new AudioStub(), {
      readyState: 4,
      seeking: false,
      paused: false,
    });
    let time = 0;
    const seeks: number[] = [];
    Object.defineProperty(audio, "currentTime", {
      get: () => time,
      set: (value) => {
        seeks.push(value);
        audio.seeking = true;
      },
    });
    const player = new ReadingPlayer(
      audio as unknown as HTMLAudioElement,
      sentences,
    );
    try {
      player.restorePosition(5000);
      vi.advanceTimersByTime(400);
      audio.seeking = false;
      time = 5.36;
      audio.dispatchEvent(new Event("seeked"));
      expect(player.positionRestored).toBe(true);
      expect(seeks).toEqual([5]);
      expect(player.snapshot().timeMs).toBe(5360);
    } finally {
      player.dispose();
    }
  });

  it(
    "bounds rejected resume seeks and " +
      "lets the listener choose a new " +
      "time",
    () => {
      const audio = Object.assign(new AudioStub(), { readyState: 4 });
      const attempts: number[] = [];
      let clock = 0;
      Object.defineProperty(audio, "currentTime", {
        get: () => clock,
        set: (target: number) => {
          attempts.push(target);
          if (target < 3) clock = target;
        },
      });
      const player = new ReadingPlayer(
        audio as unknown as HTMLAudioElement,
        sentences,
      );
      try {
        player.restorePosition(5000);
        for (let i = 0; i < 10; i++)
          audio.dispatchEvent(new Event("timeupdate"));
        expect(attempts).toEqual([5, 5, 5]);
        expect(player.positionRestored).toBe(false);
        expect(player.snapshot().error).toContain("choose a time");
        player.seek(2000);
        expect(player.positionRestored).toBe(true);
        expect(player.snapshot().timeMs).toBe(2000);
        expect(player.snapshot().error).toBe("");
      } finally {
        player.dispose();
      }
    },
  );
});
