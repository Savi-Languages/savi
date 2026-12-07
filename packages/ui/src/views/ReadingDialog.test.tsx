// @vitest-environment jsdom
import { render, fireEvent, cleanup, screen } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import ReadingDialog from "./ReadingDialog";
Object.defineProperties(HTMLDialogElement.prototype, {
  showModal: {
    configurable: true,
    value: function () {
      this.open = true;
    },
  },
  close: {
    configurable: true,
    value: function () {
      this.open = false;
    },
  },
});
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
  fireEvent.click(screen.getByRole("dialog"));
  expect(close).toHaveBeenCalledTimes(1);
});
