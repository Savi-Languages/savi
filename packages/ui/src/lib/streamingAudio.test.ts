import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readEpisodeAudioMeta } from "./clipPlayback";
import { StreamingAudio } from "./streamingAudio";

vi.mock("./clipPlayback", () => ({
  CLIP_MIME: "audio/mp4",
  readEpisodeAudioMeta: vi.fn(),
}));

class TestBuffer extends EventTarget {
  updating = false;
  buffered = { length: 0 };
  appendBuffer() {
    this.dispatchEvent(new Event("updateend"));
  }
}

class TestMediaSource extends EventTarget {
  static isTypeSupported() {
    return true;
  }

  readyState = "open";
  endOfStream = vi.fn(() => {
    this.readyState = "ended";
  });
  private length = NaN;
  readonly buffer = new TestBuffer();

  get duration() {
    return this.length;
  }

  set duration(value: number) {
    if (this.buffer.updating) throw new Error("SourceBuffer busy");
    this.length = value;
  }

  addSourceBuffer() {
    return this.buffer;
  }
}

describe("StreamingAudio duration hints", () => {
  let stream: StreamingAudio;
  let source: TestMediaSource;

  beforeEach(() => {
    vi.stubGlobal("MediaSource", TestMediaSource);
    vi.spyOn(URL, "createObjectURL").mockImplementation((media) => {
      source = media as unknown as TestMediaSource;
      return "blob:media";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  });

  afterEach(() => {
    stream?.destroy();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function open(
    sidx: { ticks: number; timescale: number } | null,
    fetchRange: ConstructorParameters<typeof StreamingAudio>[1] = () =>
      new Promise(() => {}),
  ) {
    vi.mocked(readEpisodeAudioMeta).mockResolvedValue({
      init: new Uint8Array(),
      index: {
        timescale: 1000,
        entries: [{ timeTicks: 0, moofOffset: 10 }],
      },
      totalSize: 20,
      mediaEnd: 20,
      sidx,
    });
    const audio = Object.assign(new EventTarget(), {
      currentTime: 0,
      load: vi.fn(),
      removeAttribute: vi.fn(),
    });
    const onFatal = vi.fn();
    stream = new StreamingAudio(
      audio as unknown as HTMLAudioElement,
      fetchRange,
      { knownDurationMs: 20_000, onFatal },
    );
    expect(await stream.start()).toBe(true);
    source.dispatchEvent(new Event("sourceopen"));
    return onFatal;
  }

  it("extends a legacy MediaSource after its buffer is idle", async () => {
    const onFatal = await open(null);
    expect(stream.declaredDurationMs).toBeNull();
    expect(stream.usesDurationHint()).toBe(true);
    expect(source.duration).toBe(20);

    source.buffer.updating = true;
    const updating = stream.extendDurationHint(180_000);
    expect(source.duration).toBe(20);
    source.buffer.updating = false;
    source.buffer.dispatchEvent(new Event("updateend"));
    await updating;

    expect(source.duration).toBe(180);
    expect(onFatal).not.toHaveBeenCalled();
  });

  it("signals completion for a buffered final AAC frame", async () => {
    vi.useFakeTimers();
    await open({ ticks: 30, timescale: 1000 });
    source.buffer.buffered = Object.assign(
      { length: 1 },
      { start: () => 0, end: () => 0.03 },
    );
    await vi.advanceTimersByTimeAsync(2000);
    expect(source.endOfStream).toHaveBeenCalledOnce();
  });

  it("uses the final frame over a duration estimate", async () => {
    vi.useFakeTimers();
    const request = vi.fn(async () => {
      if (request.mock.calls.length > 1) throw Error("Repeated final frame");
      source.buffer.buffered = Object.assign(
        { length: 1 },
        { start: () => 0, end: () => 0.03 },
      );
      return { bytes: new Uint8Array(10), totalSize: 20 };
    });
    await open(null, request);
    await vi.advanceTimersByTimeAsync(2500);
    expect(request).toHaveBeenCalledOnce();
    expect(source.endOfStream).toHaveBeenCalledOnce();
  });

  it("retries a stuck range and releases the pump on restart", async () => {
    vi.useFakeTimers();
    const fetch = vi.fn(() => new Promise<never>(() => {}));
    await open(null, fetch);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetch).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(22_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    stream.restart();
    source.dispatchEvent(new Event("sourceopen"));
    await vi.advanceTimersByTimeAsync(1);
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("keeps duration declared by the file", async () => {
    const onFatal = await open({ ticks: 20_000, timescale: 1000 });
    expect(stream.declaredDurationMs).toBe(20_000);
    expect(stream.usesDurationHint()).toBe(false);
    await stream.extendDurationHint(180_000);
    expect(source.duration).toBe(20);
    expect(onFatal).not.toHaveBeenCalled();
  });
});
