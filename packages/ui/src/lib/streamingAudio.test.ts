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
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  async function open(sidx: { ticks: number; timescale: number } | null) {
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
      () => new Promise(() => {}),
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

  it("keeps duration declared by the file", async () => {
    const onFatal = await open({ ticks: 20_000, timescale: 1000 });
    expect(stream.declaredDurationMs).toBe(20_000);
    expect(stream.usesDurationHint()).toBe(false);
    await stream.extendDurationHint(180_000);
    expect(source.duration).toBe(20);
    expect(onFatal).not.toHaveBeenCalled();
  });
});
