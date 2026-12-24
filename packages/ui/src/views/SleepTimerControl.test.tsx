// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRef } from "react";
import SleepTimerControl from "./SleepTimerControl";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it(
  "offers presets, shows a countdown, " +
    "replaces and cancels a running timer",
  () => {
    const audioRef = createRef<HTMLAudioElement>();
    audioRef.current = document.createElement("audio");
    const pause = vi
      .spyOn(audioRef.current, "pause")
      .mockImplementation(() => {});
    render(<SleepTimerControl audioRef={audioRef} />);
    fireEvent.click(screen.getByRole("button", { name: "Sleep timer" }));
    for (const minutes of [5, 15, 30, 45, 60, 90]) {
      expect(
        screen.getByRole("button", { name: `${minutes} min` }),
      ).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("button", { name: "15 min" }));
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Sleep timer: 15:00 remaining" }),
    );
    act(() => vi.advanceTimersByTime(1_000));
    fireEvent.click(
      screen.getByRole("button", { name: "Sleep timer: 14:59 remaining" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "30 min" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Sleep timer: 30:00 remaining" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel timer" }));
    expect(screen.getByRole("button", { name: "Sleep timer" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(
      "Sleep timer cancelled.",
    );
    act(() => vi.advanceTimersByTime(1_800_000));
    expect(pause).not.toHaveBeenCalled();
  },
);

it(
  "closes on Escape or outside interaction " + "without cancelling the timer",
  () => {
    const audioRef = createRef<HTMLAudioElement>();
    render(<SleepTimerControl audioRef={audioRef} />);
    fireEvent.click(screen.getByRole("button", { name: "Sleep timer" }));
    fireEvent.click(screen.getByRole("button", { name: "5 min" }));
    const trigger = screen.getByRole("button", {
      name: "Sleep timer: 5:00 remaining",
    });
    fireEvent.click(trigger);
    fireEvent.keyDown(screen.getByRole("button", { name: "15 min" }), {
      key: "Escape",
    });
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("group")).toBeNull();
    expect(trigger.getAttribute("aria-label")).toContain("5:00 remaining");
  },
);

it("keeps Escape usable when playback ends on Cancel", () => {
  const audioRef = createRef<HTMLAudioElement>();
  audioRef.current = document.createElement("audio");
  render(<SleepTimerControl audioRef={audioRef} />);
  const timer = screen.getByRole("button", { name: "Sleep timer" });
  fireEvent.click(timer);
  fireEvent.click(screen.getByRole("button", { name: "5 min" }));
  fireEvent.click(timer);
  screen.getByRole("button", { name: "Cancel timer" }).focus();
  fireEvent.ended(audioRef.current);
  expect(document.activeElement).toBe(timer);
  fireEvent.keyDown(timer, { key: "Escape" });
  expect(screen.queryByRole("group")).toBeNull();
});
