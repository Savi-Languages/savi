// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import JapanesePlacement from "./JapanesePlacement";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
});
it("requires consent and retains answers after a failed save", async () => {
  api.setToken("dev:one");
  const save = vi
    .spyOn(api, "putSetting")
    .mockRejectedValueOnce(Error())
    .mockImplementation(async (_, value, updatedAtMs) => ({
      value,
      updatedAtMs,
      version: 1,
    }));
  const mark = vi.spyOn(api, "postEvents");
  render(<JapanesePlacement close={() => {}} />);
  for (let i = 0; i < 12; i++) {
    fireEvent.click(screen.getByText("I don’t know"));
    fireEvent.click(screen.getByText(i === 11 ? "See result" : "Next word"));
  }
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Use this estimate"));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByText("Use this estimate"));
  expect(await screen.findByText("Placement saved.")).toBeTruthy();
  expect(mark).not.toHaveBeenCalled();
  expect(save).toHaveBeenCalledTimes(2);
});
it("can cancel before saving", () => {
  const close = vi.fn();
  const save = vi.spyOn(api, "putSetting");
  render(<JapanesePlacement close={close} />);
  fireEvent.click(screen.getByText("Cancel"));
  expect(close).toHaveBeenCalledOnce();
  expect(save).not.toHaveBeenCalled();
});
