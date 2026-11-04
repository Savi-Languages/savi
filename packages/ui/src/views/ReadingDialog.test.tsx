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
