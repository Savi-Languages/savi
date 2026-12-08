// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import LineFlagButton from "./LineFlagButton";
import { queue, drainSoon } from "../lib/instances";
vi.mock("../lib/instances", () => ({
  queue: { enqueue: vi.fn() },
  drainSoon: vi.fn(),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it(
  "queues the exact cue for review and shows confirmation only after " +
    "storage succeeds",
  async () => {
    vi.mocked(queue.enqueue).mockResolvedValue({} as never);
    render(<LineFlagButton episodeId="show/episode" lineId={302} />);
    fireEvent.click(
      screen.getByRole("button", { name: "Flag line 303 for review" }),
    );
    await waitFor(() =>
      expect(
        screen
          .getByRole("button", { name: "Line 303 flagged" })
          .hasAttribute("disabled"),
      ).toBe(true),
    );
    expect(queue.enqueue).toHaveBeenCalledExactlyOnceWith("flag", {
      episodeId: "show/episode",
      lineId: 302,
    });
    expect(drainSoon).toHaveBeenCalledOnce();
  },
);
it("offers retry if the action could not be stored", async () => {
  vi.mocked(queue.enqueue).mockRejectedValue(Error("disk full"));
  render(<LineFlagButton episodeId="show/episode" lineId={1} />);
  fireEvent.click(screen.getByRole("button"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  expect(screen.getByRole("button").hasAttribute("disabled")).toBe(false);
  expect(drainSoon).not.toHaveBeenCalled();
});

it("shows progress until the exact line is stored", async () => {
  let done!: () => void;
  const onFlag = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        done = resolve;
      }),
  );
  render(<LineFlagButton episodeId="episode" lineId={3} onFlag={onFlag} />);
  const flag = screen.getByRole("button");
  fireEvent.click(flag);
  expect(flag.getAttribute("aria-label")).toBe("Saving line 4 for review");
  expect(flag.getAttribute("aria-busy")).toBe("true");
  expect(flag.querySelector(".savi-loading-mark")).toBeTruthy();
  fireEvent.click(flag);
  expect(onFlag).toHaveBeenCalledTimes(1);
  done();
  await screen.findByRole("button", { name: "Line 4 flagged" });
  expect(flag.getAttribute("aria-busy")).toBeNull();
});
