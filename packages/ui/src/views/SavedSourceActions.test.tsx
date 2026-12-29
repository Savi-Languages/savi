// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SavedSourceActions from "./SavedSourceActions";
import type { WatchReviewItem } from "../lib/watchReview";

const destination = vi.hoisted(() => vi.fn());
vi.mock("../lib/savedSources", () => ({ savedDestination: destination }));
afterEach(cleanup);

it.each(["Read", "Listen"])("ignores stale %s after removal", async (name) => {
  const item = {
    id: "one",
    lineStartMs: 2000,
    lineEndMs: 4000,
  } as WatchReviewItem;
  let finish!: () => void;
  destination.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({ page: "reading", bookId: "old" });
      }),
  );
  const openRoute = vi.fn();
  const close = vi.fn();
  const view = (verified: boolean) => (
    <SavedSourceActions
      item={item}
      verified={verified}
      openRoute={openRoute}
      close={close}
    />
  );
  const panel = render(view(true));
  fireEvent.click(screen.getByRole("button", { name }));
  panel.rerender(view(false));
  panel.rerender(view(true));
  await act(async () => finish());
  expect(openRoute).not.toHaveBeenCalled();
  expect(close).not.toHaveBeenCalled();
  expect(
    (screen.getByRole("button", { name }) as HTMLButtonElement).disabled,
  ).toBe(false);
});
