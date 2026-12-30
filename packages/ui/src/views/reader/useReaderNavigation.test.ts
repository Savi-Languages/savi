// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useReaderNavigation } from "./useReaderNavigation";

afterEach(cleanup);

const encounter = { index: 0, text: "First", listen: true };

function reader() {
  return {
    doc: { sentences: [{ text: "First", startMs: 0 }, { text: "Second" }] },
    audioSource: { url: "", status: null },
    viewport: { jump: vi.fn(), followingAudio: false },
    listen: false,
    setListen: vi.fn(),
    setNotice: vi.fn(),
  };
}

it("waits for audio and previews a saved line only once", () => {
  const props = { ...reader(), encounter };
  const { rerender } = renderHook(useReaderNavigation, { initialProps: props });
  expect(props.viewport.jump).not.toHaveBeenCalled();
  rerender({ ...props, audioSource: { url: "blob:first", status: null } });
  rerender({ ...props, audioSource: { url: "blob:second", status: null } });
  expect(props.viewport.jump).toHaveBeenCalledExactlyOnceWith(0, true, false);
  expect(props.setListen).toHaveBeenCalledWith(true);
  expect(props.setNotice).not.toHaveBeenCalled();
});

it("preserves the last position when the saved text changed", () => {
  const props = reader();
  renderHook(() =>
    useReaderNavigation({ ...props, encounter: { ...encounter, text: "Old" } }),
  );
  expect(props.viewport.jump).not.toHaveBeenCalled();
  expect(props.setNotice).toHaveBeenCalledWith(
    "The saved line has changed. Showing your last position.",
  );
});

it("opens the saved line as text if audio is unavailable", () => {
  const props = reader();
  renderHook(() =>
    useReaderNavigation({
      ...props,
      encounter,
      audioSource: { url: "", status: "unavailable" },
    }),
  );
  expect(props.viewport.jump).toHaveBeenCalledWith(0, false, false);
  expect(props.setListen).toHaveBeenCalledWith(false);
  expect(props.setNotice).toHaveBeenCalledWith(
    "Audio unavailable. Showing the saved line.",
  );
});

it("seeks only timed passages and leaves listening on resume", () => {
  const props = { ...reader(), listen: true };
  const { result } = renderHook(() => useReaderNavigation(props));
  result.current(0);
  expect(props.viewport.jump).toHaveBeenLastCalledWith(0, true);
  expect(props.setListen).not.toHaveBeenCalled();
  result.current(1);
  expect(props.viewport.jump).toHaveBeenLastCalledWith(1, false);
  expect(props.setListen).toHaveBeenCalledWith(false);
  props.setListen.mockClear();
  result.current(0, true);
  expect(props.viewport.jump).toHaveBeenLastCalledWith(0, false);
  expect(props.setListen).toHaveBeenCalledWith(false);
});
