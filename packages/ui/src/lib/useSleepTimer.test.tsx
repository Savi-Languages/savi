// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { useSleepTimer } from "./useSleepTimer";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup() {
  const audio = document.createElement("audio");
  const pause = vi.spyOn(audio, "pause").mockImplementation(() => {});
  const ref = { current: audio };
  const hook = renderHook(() => useSleepTimer(ref));
  return { ...hook, audio, pause };
}

describe("sleep timer", () => {
  it("adopts a native timer when a preview becomes the playback owner", () => {
    const ref: { current: HTMLAudioElement | null } = { current: null };
    const hook = renderHook(
      ({ ownsPlayback }) => useSleepTimer(ref, undefined, ownsPlayback),
      { initialProps: { ownsPlayback: false } },
    );
    expect(hook.result.current.active).toBe(false);

    const audio = document.createElement("audio");
    const deadline = Date.now() + 240_000;
    const setSleepDeadline = vi.fn();
    const pause = vi.spyOn(audio, "pause").mockImplementation(() => {});
    Object.assign(audio, {
      setSleepDeadline,
      retainedSleepDeadline: () => deadline,
    });
    ref.current = audio;
    hook.rerender({ ownsPlayback: true });

    expect(hook.result.current.remainingSeconds).toBe(240);
    expect(setSleepDeadline).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(240_000));
    expect(pause).toHaveBeenCalledOnce();
    expect(setSleepDeadline).toHaveBeenCalledWith(null);
  });

  it(
    "hands a retained native deadline to the successor view without " +
      "clearing or extending it",
    () => {
      const audio = document.createElement("audio");
      let nativeDeadline: number | null = null;
      const setSleepDeadline = vi.fn((value: number | null) => {
        nativeDeadline = value;
      });
      Object.assign(audio, {
        setSleepDeadline,
        retainedSleepDeadline: () => nativeDeadline,
      });
      const pause = vi.spyOn(audio, "pause").mockImplementation(() => {});
      const ref = { current: audio };
      const first = renderHook(() => useSleepTimer(ref));
      act(() => first.result.current.start(5));
      act(() => vi.advanceTimersByTime(60_000));
      first.unmount();
      expect(nativeDeadline).toBe(1_300_000);
      const successor = renderHook(() => useSleepTimer(ref));
      expect(successor.result.current.active).toBe(true);
      expect(successor.result.current.remainingSeconds).toBe(240);
      act(() => vi.advanceTimersByTime(240_000));
      expect(pause).toHaveBeenCalledOnce();
      expect(nativeDeadline).toBeNull();
      expect(successor.result.current.active).toBe(false);
    },
  );
  it(
    "arms, replaces and clears native deadlines so the OS can pause while " +
      "JS is suspended",
    () => {
      const { result, audio, unmount } = setup();
      const setSleepDeadline = vi.fn();
      Object.assign(audio, { setSleepDeadline });
      act(() => result.current.start(5));
      expect(setSleepDeadline).toHaveBeenLastCalledWith(Date.now() + 300_000);
      act(() => result.current.start(15));
      expect(setSleepDeadline).toHaveBeenLastCalledWith(Date.now() + 900_000);
      act(() => result.current.cancel());
      expect(setSleepDeadline).toHaveBeenLastCalledWith(null);
      act(() => result.current.start(5));
      vi.setSystemTime(Date.now() + 301_000);
      fireEvent.timeUpdate(audio);
      expect(setSleepDeadline).toHaveBeenLastCalledWith(null);
      act(() => result.current.start(5));
      unmount();
      expect(setSleepDeadline).toHaveBeenLastCalledWith(null);
    },
  );

  it("pauses once at the deadline and allows later playback", () => {
    const { result, audio, pause } = setup();
    act(() => result.current.start(5));
    act(() => vi.advanceTimersByTime(299_999));
    expect(pause).not.toHaveBeenCalled();
    expect(result.current.remainingSeconds).toBe(1);
    act(() => vi.advanceTimersByTime(1));
    expect(pause).toHaveBeenCalledOnce();
    expect(result.current.active).toBe(false);
    expect(result.current.message).toBe(
      "Sleep timer finished. Playback paused.",
    );
    fireEvent.play(audio);
    act(() => vi.advanceTimersByTime(60_000));
    expect(pause).toHaveBeenCalledOnce();
  });

  it("keeps counting while paused, regardless of speed or seeking", () => {
    const { result, audio, pause } = setup();
    act(() => result.current.start(5));
    audio.playbackRate = 1.5;
    audio.currentTime = 1_000;
    fireEvent.pause(audio);
    act(() => vi.advanceTimersByTime(60_000));
    expect(result.current.remainingSeconds).toBe(240);
    act(() => vi.advanceTimersByTime(240_000));
    expect(pause).toHaveBeenCalledOnce();
  });

  it("replaces the old deadline when a new duration is chosen", () => {
    const { result, pause } = setup();
    act(() => result.current.start(5));
    act(() => vi.advanceTimersByTime(60_000));
    act(() => result.current.start(15));
    act(() => vi.advanceTimersByTime(240_000));
    expect(pause).not.toHaveBeenCalled();
    expect(result.current.remainingSeconds).toBe(660);
    act(() => vi.advanceTimersByTime(660_000));
    expect(pause).toHaveBeenCalledOnce();
  });

  it("cancels without pausing", () => {
    const { result, pause } = setup();
    act(() => result.current.start(5));
    act(() => result.current.cancel());
    act(() => vi.advanceTimersByTime(600_000));
    expect(result.current.active).toBe(false);
    expect(pause).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  for (const event of ["timeupdate", "visibilitychange", "pageshow"]) {
    it(
      `checks the wall-clock deadline on ${event} when timers were ` +
        `suspended`,
      () => {
        const { result, audio, pause } = setup();
        act(() => result.current.start(5));
        // Advance the clock without executing interval/timeout callbacks.
        vi.setSystemTime(Date.now() + 301_000);
        fireEvent(
          event === "visibilitychange"
            ? document
            : event === "pageshow"
              ? window
              : audio,
          new Event(event),
        );
        expect(pause).toHaveBeenCalledOnce();
        expect(result.current.active).toBe(false);
      },
    );
  }

  it("silently clears an expired timer on the next deliberate play", () => {
    const { result, audio, pause } = setup();
    act(() => result.current.start(5));
    vi.setSystemTime(Date.now() + 301_000);
    act(() => result.current.beforePlay());
    fireEvent.play(audio);
    expect(pause).not.toHaveBeenCalled();
    expect(result.current.active).toBe(false);
    expect(result.current.message).toBe("");
  });

  it("enforces expiry on a queued play event", () => {
    const { result, audio, pause } = setup();
    act(() => result.current.start(5));
    act(() => result.current.beforePlay());
    vi.setSystemTime(Date.now() + 301_000);
    fireEvent.play(audio);
    fireEvent.timeUpdate(audio);
    expect(pause).toHaveBeenCalledOnce();
    expect(result.current.active).toBe(false);
  });

  it("clears the timer when the episode finishes", () => {
    const { result, audio, pause } = setup();
    act(() => result.current.start(15));
    fireEvent.ended(audio);
    act(() => vi.advanceTimersByTime(900_000));
    expect(result.current.active).toBe(false);
    expect(pause).not.toHaveBeenCalled();
  });

  it("removes timers and listeners when leaving the player", () => {
    const { result, audio, pause, unmount } = setup();
    act(() => result.current.start(5));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    vi.setSystemTime(Date.now() + 600_000);
    fireEvent.timeUpdate(audio);
    fireEvent(document, new Event("visibilitychange"));
    expect(pause).not.toHaveBeenCalled();
  });

  it("attaches to an audio ref populated during the React commit", () => {
    let start!: (minutes: number) => void;
    function Player() {
      const ref = useRef<HTMLAudioElement>(null);
      start = useSleepTimer(ref).start;
      return <audio ref={ref} />;
    }
    const { container } = render(<Player />);
    const audio = container.querySelector("audio")!;
    const pause = vi.spyOn(audio, "pause").mockImplementation(() => {});
    act(() => start(5));
    vi.setSystemTime(Date.now() + 301_000);
    fireEvent.timeUpdate(audio);
    expect(pause).toHaveBeenCalledOnce();
  });
});
