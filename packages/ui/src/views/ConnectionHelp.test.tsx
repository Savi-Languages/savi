// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { api } from "../lib/instances";
import { ApiError } from "../lib/api";
import * as progress from "../lib/accountProgress";
import ConnectionHelp from "./ConnectionHelp";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  api.setToken("");
});

it("retries one service and flags expired or cached settings", async () => {
  api.setToken("dev:one");
  const settings = vi
    .spyOn(api, "getSettings")
    .mockRejectedValueOnce(new ApiError(401, "expired"))
    .mockResolvedValue({ settings: {}, offline: true } as never);
  const pending = vi
    .spyOn(progress, "pendingProgress")
    .mockResolvedValue({
      reading: 1,
      listening: 1,
      activity: 0,
      deviceOnly: 0,
    });
  const library = vi
    .spyOn(api, "getDriveStatus")
    .mockRejectedValueOnce(Error("down"))
    .mockResolvedValue({ connected: true } as never);
  const keys = vi
    .spyOn(api, "listApiKeys")
    .mockResolvedValue({ keys: [] } as never);
  const view = render(<ConnectionHelp drive />);
  await screen.findByText("Sign-in expired");
  expect(screen.getByText("2 pending")).toBeTruthy();
  expect(screen.getByText("Unavailable")).toBeTruthy();
  expect(view.container.querySelectorAll("time")).toHaveLength(4);
  fireEvent.click(screen.getByText("Audio library"));
  fireEvent.click(
    screen.getByRole("button", { name: "Recheck Audio library" }),
  );
  await screen.findByText("Connected");
  expect(library).toHaveBeenCalledTimes(2);
  for (const call of [pending, keys, settings])
    expect(call).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Account"));
  fireEvent.click(screen.getByRole("button", { name: "Recheck Account" }));
  await waitFor(() => expect(screen.getByText("Offline")).toBeTruthy());
  expect(library).toHaveBeenCalledTimes(2);
});

it("skips network checks and pending counts offline", async () => {
  api.setToken("dev:two");
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const settings = vi.spyOn(api, "getSettings");
  render(<ConnectionHelp drive={false} />);
  expect(screen.getAllByText("Offline")).toHaveLength(3);
  expect(settings).not.toHaveBeenCalled();
});
