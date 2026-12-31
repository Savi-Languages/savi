// @vitest-environment jsdom
import { createRef } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { RecordingPreview, type PreviewHandle } from "./TranscriptClip";

function fixture(loaded = true) {
  vi.useFakeTimers();
  const play = vi
    .spyOn(HTMLMediaElement.prototype, "play")
    .mockResolvedValue(undefined);
  const pause = vi
    .spyOn(HTMLMediaElement.prototype, "pause")
    .mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:synthetic");
      static revokeObjectURL = revoke;
    },
  );
  const controls = createRef<PreviewHandle>();
  const onRow = vi.fn();
  const view = (name: string) => (
    <RecordingPreview
      ref={controls}
      file={new File(["fixture"], name)}
      onRow={onRow}
    />
  );
  const { container, rerender } = render(view("one.wav"));
  const element = container.querySelector("audio")!;
  const metadata = () => {
    Object.defineProperty(element, "duration", { value: 6 });
    fireEvent.loadedMetadata(element);
  };
  if (loaded) metadata();
  const passage = (row = 1, start = 1000, end = 1200) =>
    act(() => controls.current!.passage({ row, start, end }));
  const press = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name }));
  return {
    play,
    pause,
    revoke,
    element,
    metadata,
    passage,
    onRow,
    press,
    replace: () => rerender(view("two.wav")),
  };
}
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("enforces a short excerpt after switching from full playback", () => {
  const { press, passage, element, onRow } = fixture();
  press("Play preview");
  passage();
  expect(element.currentTime).toBe(1);
  element.currentTime = 1.21;
  // A browser timeupdate can arrive after the whole passage has played.
  act(() => {
    vi.advanceTimersByTime(40);
  });
  expect(element.currentTime).toBe(1);
  expect(onRow).toHaveBeenLastCalledWith(null);
  expect(screen.getByText("Play preview")).toBeDefined();
});
it("preserves a paused seek and resets when a different part plays", () => {
  const { press, passage, element } = fixture();
  passage();
  press("Pause preview");
  fireEvent.change(screen.getByRole("slider"), { target: { value: "1.1" } });
  press("Play preview");
  expect(element.currentTime).toBeCloseTo(1.1);
  passage(2, 1700, 2500);
  expect(element.currentTime).toBeCloseTo(1.7);
  element.currentTime = 2.1;
  press("Stop preview");
  expect(element.currentTime).toBeCloseTo(1.7);
  press("Full recording");
  expect(element.currentTime).toBe(0);
});
it.each([
  [7000, 7500],
  [2000, 1000],
  [-1, 100],
  [NaN, 120],
  [1, Infinity],
])("rejects invalid bounds %s to %s without poisoning replay", (a, b) => {
  const { passage, play, press, element } = fixture();
  passage(1, a, b);
  expect(play).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toMatch(/missing/);
  press("Play preview");
  expect(play).toHaveBeenCalledOnce();
  expect(element.currentTime).toBe(0);
});
it("rechecks a pending passage once duration is available", () => {
  const { passage, metadata, onRow } = fixture(false);
  passage(2, 7500, 9000);
  metadata();
  expect(onRow).toHaveBeenLastCalledWith(null);
  expect(screen.getByRole("alert").textContent).toMatch(/missing/);
  expect(screen.getByRole("slider").getAttribute("min")).toBe("0");
});
it("keeps a paused edit point when the decoder reports a nearby frame", () => {
  const { passage, press, element } = fixture();
  passage(2, 2400, 5200);
  press("Pause preview");
  const slider = screen.getByRole("slider") as HTMLInputElement;
  fireEvent.change(slider, { target: { value: "2.41" } });
  element.currentTime = 2.49;
  fireEvent.timeUpdate(element);
  expect(slider.value).toBe("2.41");
  press("Play preview");
  expect(element.currentTime).toBe(2.41);
  element.currentTime = 2.75;
  fireEvent.timeUpdate(element);
  expect(slider.value).toBe("2.75");
  press("Stop preview");
  element.currentTime = 2.42;
  fireEvent.timeUpdate(element);
  expect(slider.value).toBe("2.4");
  press("Play preview");
  expect(element.currentTime).toBe(2.4);
});
it("resumes an interrupted excerpt at the same position", () => {
  const { play, press, passage, element, onRow } = fixture();
  passage(2, 2000, 5000);
  element.currentTime = 3.25;
  fireEvent.timeUpdate(element);
  fireEvent.pause(element);
  expect(onRow).toHaveBeenLastCalledWith(null);
  expect(play).toHaveBeenCalledOnce();
  press("Play preview");
  expect(play).toHaveBeenCalledTimes(2);
  expect(element.currentTime).toBeCloseTo(3.25);
  expect(onRow).toHaveBeenLastCalledWith(2);
  press("Stop preview");
  expect(element.currentTime).toBe(2);
});
it("distinguishes undecodable audio from a denied play request", async () => {
  const { play, passage, element, onRow } = fixture();
  play.mockRejectedValueOnce(new DOMException("Format", "NotSupportedError"));
  await act(async () => passage());
  expect(onRow).toHaveBeenLastCalledWith(null);
  const message = () => screen.getByRole("alert").textContent;
  expect(message()).toMatch(/cannot play this audio format/);
  Object.defineProperty(element, "error", { value: { code: 4 } });
  fireEvent.error(element);
  expect(message()).toMatch(/cannot play this audio format/);
});
it("drops a late rejection and releases the replaced file", async () => {
  const { play, pause, revoke, passage, replace, element } = fixture();
  let deny!: (error: Error) => void;
  play.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        deny = reject;
      }),
  );
  passage();
  replace();
  expect(pause).toHaveBeenCalled();
  expect(revoke).toHaveBeenCalledOnce();
  expect(element.getAttribute("src")).toBe("blob:synthetic");
  await act(async () => {
    deny(Error("late"));
  });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText("Play preview")).toBeDefined();
});
