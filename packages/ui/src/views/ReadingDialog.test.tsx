// @vitest-environment jsdom
import { render, fireEvent, cleanup, screen } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import ReadingDialog from "./ReadingDialog";
afterEach(cleanup);
it("Android Back dismisses only the most recently opened dialog", () => {
  const outer = vi.fn();
  const inner = vi.fn();
  render(
    <>
      <ReadingDialog title="Settings" onClose={outer}>
        Settings
      </ReadingDialog>
      <ReadingDialog title="Import" onClose={inner}>
        Import
      </ReadingDialog>
    </>,
  );
  const back = new Event("savi:native-back", { cancelable: true });
  window.dispatchEvent(back);
  expect(back.defaultPrevented).toBe(true);
  expect(inner).toHaveBeenCalledOnce();
  expect(outer).not.toHaveBeenCalled();
});
it(
  "keeps the dialog open when its file chooser emits a bubbling cancel " +
    "event",
  () => {
    const close = vi.fn();
    render(
      <ReadingDialog title="Import" onClose={close}>
        <input type="file" aria-label="Collection" />
      </ReadingDialog>,
    );
    fireEvent(
      screen.getByLabelText("Collection"),
      new Event("cancel", { bubbles: true, cancelable: true }),
    );
    expect(close).not.toHaveBeenCalled();
    fireEvent(
      screen.getByRole("dialog"),
      new Event("cancel", { bubbles: false, cancelable: true }),
    );
    expect(close).toHaveBeenCalledTimes(1);
  },
);
it("closes when the user taps the dialog backdrop", () => {
  const close = vi.fn();
  render(
    <ReadingDialog title="Study" onClose={close}>
      <p>Word</p>
    </ReadingDialog>,
  );
  const dialog = screen.getByRole("dialog");
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(
    new DOMRect(20, 50, 200, 180),
  );
  const point = { bubbles: true, clientX: 10, clientY: 20, button: 0 };
  // jsdom does not supply the primary pointer flag on a mouse event.
  fireEvent(
    dialog,
    Object.assign(new MouseEvent("pointerdown", point), {
      isPrimary: true,
    }),
  );
  fireEvent.pointerUp(dialog, point);
  fireEvent.click(dialog, point);
  expect(close).toHaveBeenCalledTimes(1);
});
