// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import ReadingWordButton from "./ReadingWordButton";

afterEach(cleanup);

it("keeps the same focused word when audio becomes seekable", () => {
  function word(onHold?: () => void) {
    return (
      <ReadingWordButton onHold={onHold}>
        <ruby>
          海<rt>うみ</rt>
        </ruby>
      </ReadingWordButton>
    );
  }
  const { rerender } = render(word());
  const button = screen.getByRole("button");
  const guide = screen.getByText("うみ");
  button.focus();
  rerender(word(vi.fn()));
  expect(screen.getByText("うみ")).toBe(guide);
  expect(document.activeElement).toBe(button);
  rerender(word());
  expect(screen.getByRole("button")).toBe(button);
  expect(document.activeElement).toBe(button);
});
