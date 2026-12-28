// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { configurePlaybackElement, PlaybackElement } from "./playbackElement";

type NativeAudio = HTMLAudioElement & {
  refresh: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
};

function retainedAudio(src: string, paused: boolean): NativeAudio {
  const audio = document.createElement("audio") as NativeAudio;
  Object.defineProperties(audio, {
    src: { configurable: true, writable: true, value: src },
    paused: { configurable: true, value: paused },
    currentTime: { configurable: true, writable: true, value: 42 },
    duration: { configurable: true, value: 100 },
    readyState: { configurable: true, value: 4 },
  });
  audio.refresh = vi.fn().mockResolvedValue(undefined);
  audio.dispose = vi.fn();
  vi.spyOn(audio, "load").mockImplementation(() => {});
  vi.spyOn(audio, "pause").mockImplementation(() => {});
  return audio;
}

afterEach(() => {
  cleanup();
  configurePlaybackElement(null);
  vi.restoreAllMocks();
});

describe("retained native playback", () => {
  it("resyncs the mounted player on foreground and detaches", () => {
    const audio = retainedAudio("file:///episode-a.m4a", true);
    configurePlaybackElement(() => audio);
    const view = render(<PlaybackElement keepAlive src={audio.src} />);
    audio.refresh.mockClear();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(audio.refresh).toHaveBeenCalledOnce();
    view.unmount();
    document.dispatchEvent(new Event("visibilitychange"));
    expect(audio.refresh).toHaveBeenCalledOnce();
  });

  it("delivers completion missed before the successor mounted", () => {
    const audio = retainedAudio("file:///episode-b.m4a", true);
    Object.defineProperty(audio, "ended", { value: true });
    configurePlaybackElement(() => audio);
    const onEnded = vi.fn();
    const element = (
      <PlaybackElement keepAlive src={audio.src} onEnded={onEnded} />
    );
    const view = render(element);
    view.rerender(element);
    expect(onEnded).toHaveBeenCalledOnce();
    expect(audio.load).not.toHaveBeenCalled();
  });

  it("does not adopt playback state from a different recording", () => {
    const audio = retainedAudio("file:///episode-a.m4a", false);
    configurePlaybackElement(() => audio);
    const onPlay = vi.fn();
    const onTimeUpdate = vi.fn();

    render(
      <PlaybackElement
        keepAlive
        src="file:///episode-b.m4a"
        onPlay={onPlay}
        onTimeUpdate={onTimeUpdate}
      />,
    );

    expect(audio.refresh).not.toHaveBeenCalled();
    expect(onPlay).not.toHaveBeenCalled();
    expect(onTimeUpdate).not.toHaveBeenCalled();
    expect(audio.src).toBe("file:///episode-b.m4a");
    expect(audio.load).toHaveBeenCalledOnce();
  });

  it(
    "retries a failed native load when explicit Retry resolves the same " +
      "cached URI",
    () => {
      const audio = retainedAudio("file:///episode-a.m4a", true);
      configurePlaybackElement(() => audio);
      const view = render(<PlaybackElement keepAlive src={audio.src} />);
      Object.defineProperty(audio, "error", {
        configurable: true,
        value: { code: 3, message: "Recording could not load" },
      });
      audio.refresh.mockClear();
      // Player Retry temporarily clears the resolved URL, then returns the same
      // native cached path. URI equality must not preserve the failed engine.
      view.rerender(<PlaybackElement keepAlive />);
      view.rerender(<PlaybackElement keepAlive src="file:///episode-a.m4a" />);
      expect(audio.refresh).not.toHaveBeenCalled();
      expect(audio.load).toHaveBeenCalledOnce();
      view.rerender(<PlaybackElement keepAlive src="file:///episode-a.m4a" />);
      expect(audio.load).toHaveBeenCalledOnce();
    },
  );

  it("adopts the retained state when reopening the same recording", () => {
    const audio = retainedAudio("file:///episode-a.m4a", false);
    configurePlaybackElement(() => audio);
    const onPlay = vi.fn();
    const onTimeUpdate = vi.fn();
    const onNativeAdopt = vi.fn();

    render(
      <PlaybackElement
        keepAlive
        src="file:///episode-a.m4a"
        onPlay={onPlay}
        onTimeUpdate={onTimeUpdate}
        onNativeAdopt={onNativeAdopt}
      />,
    );

    expect(audio.refresh).toHaveBeenCalledOnce();
    expect(onNativeAdopt).toHaveBeenCalledWith(audio);
    expect(onPlay).toHaveBeenCalledOnce();
    expect(onTimeUpdate).toHaveBeenCalledOnce();
    expect(audio.load).not.toHaveBeenCalled();
  });
  it(
    "adopts an already-paused successor " + "without starting or seeking it",
    () => {
      const audio = retainedAudio("file:///next.m4a", true);
      configurePlaybackElement(() => audio);
      const adopt = vi.fn();
      render(
        <PlaybackElement
          keepAlive
          src="file:///next.m4a"
          onNativeAdopt={adopt}
        />,
      );
      expect(adopt).toHaveBeenCalledWith(audio);
      expect(audio.currentTime).toBe(42);
      expect(audio.paused).toBe(true);
      expect(audio.load).not.toHaveBeenCalled();
    },
  );
});

describe("transient native playback", () => {
  it("keeps the native listener alive when an async source arrives", () => {
    const audio = retainedAudio("", true);
    configurePlaybackElement(() => audio);
    const view = render(<PlaybackElement />);

    view.rerender(<PlaybackElement src="file:///reading-audio/book.wav" />);

    expect(audio.src).toBe("file:///reading-audio/book.wav");
    expect(audio.load).toHaveBeenCalledOnce();
    expect(audio.dispose).not.toHaveBeenCalled();

    view.unmount();
    expect(audio.dispose).toHaveBeenCalledOnce();
  });
});
