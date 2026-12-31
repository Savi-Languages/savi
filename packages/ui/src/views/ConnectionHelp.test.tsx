// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  act,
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
  vi.useRealTimers();
  vi.restoreAllMocks();
  api.setToken("");
});

it("retries one service and flags expired or cached settings", async () => {
  api.setToken("dev:one");
  const settings = vi
    .spyOn(api, "getSettings")
    .mockRejectedValueOnce(new ApiError(401, "expired"))
    .mockResolvedValue({ settings: {}, offline: true } as never);
  const pending = vi.spyOn(progress, "pendingProgress").mockResolvedValue({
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

it("retains offline check times per account and server", async () => {
  api.setToken("dev:timestamps-one");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  const settings = vi
    .spyOn(api, "getSettings")
    .mockResolvedValue({ settings: {}, offline: false } as never);
  const pending = vi.spyOn(progress, "pendingProgress").mockResolvedValue({
    reading: 3,
    listening: 0,
    activity: 0,
    deviceOnly: 0,
  });
  const audio = vi
    .spyOn(api, "getDriveStatus")
    .mockResolvedValue({ connected: true } as never);
  const captions = vi
    .spyOn(api, "listApiKeys")
    .mockResolvedValue({ keys: [] } as never);
  const view = render(<ConnectionHelp drive />);
  await screen.findByText("3 pending");
  const stamps = () =>
    Array.from(document.querySelectorAll("time"), (t) => t.dateTime);
  await waitFor(() => expect(stamps()).toHaveLength(4));
  const previous = stamps();
  expect(previous).toHaveLength(4);
  view.unmount();
  online.mockReturnValue(false);
  const offline = render(<ConnectionHelp drive />);
  expect(screen.getAllByText("Offline")).toHaveLength(4);
  expect(screen.queryByText("3 pending")).toBeNull();
  expect(stamps()).toEqual(previous);
  act(() => api.setToken("dev:timestamps-two"));
  expect(stamps()).toEqual([]);
  expect(screen.getAllByText("Not checked yet")).toHaveLength(4);
  act(() => api.setToken("dev:timestamps-one"));
  expect(stamps()).toEqual(previous);
  const origin = api.hasBaseUrl ? api.baseUrl : "";
  try {
    act(() => api.setBaseUrl("https://other.example.test"));
    expect(stamps()).toEqual([]);
  } finally {
    offline.unmount();
    api.setBaseUrl(origin);
  }
  for (const call of [settings, pending, audio, captions])
    expect(call).toHaveBeenCalledTimes(1);
});

it("ignores late pending counts when the account changes", async () => {
  api.setToken("dev:leaving");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.spyOn(api, "getSettings").mockResolvedValue({
    settings: {},
    offline: false,
  } as never);
  vi.spyOn(api, "listApiKeys").mockResolvedValue({ keys: [] } as never);
  let resolve!: (
    value: Awaited<ReturnType<typeof progress.pendingProgress>>,
  ) => void;
  const pending = vi
    .spyOn(progress, "pendingProgress")
    .mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    )
    .mockResolvedValue({
      reading: 0,
      listening: 0,
      activity: 0,
      deviceOnly: 0,
    });
  render(<ConnectionHelp drive={false} />);
  await screen.findByText("Connected");
  act(() => api.setToken("dev:arriving"));
  await act(async () =>
    resolve({ reading: 7, listening: 0, activity: 0, deviceOnly: 0 }),
  );
  expect(screen.queryByText("7 pending")).toBeNull();
  await screen.findByText("No pending changes");
  expect(pending).toHaveBeenCalledTimes(2);
  online.mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
  act(() => api.setToken("dev:leaving"));
  expect(document.querySelectorAll("time")).toHaveLength(2);
  expect(screen.getByText("Not checked yet")).toBeTruthy();
});

it.each(["", "opaque-fixture"])(
  "discards checks after closing help without an account subject (%s)",
  async (token) => {
    api.setToken(token);
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    vi.spyOn(api, "getSettings").mockResolvedValue({
      settings: {},
      offline: false,
    } as never);
    vi.spyOn(api, "listApiKeys").mockResolvedValue({ keys: [] } as never);
    vi.spyOn(progress, "pendingProgress").mockResolvedValue({
      reading: 1,
      listening: 0,
      activity: 0,
      deviceOnly: 0,
    });
    const panel = render(<ConnectionHelp drive={false} />);
    await screen.findByText("1 pending");
    panel.unmount();
    online.mockReturnValue(false);
    render(<ConnectionHelp drive={false} />);
    expect(document.querySelectorAll("time")).toHaveLength(0);
    expect(screen.queryByText("1 pending")).toBeNull();
  },
);

it("shows the latest check from either panel when offline", async () => {
  api.setToken("dev:both-panels");
  const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.spyOn(api, "getSettings").mockResolvedValue({
    settings: {},
    offline: false,
  } as never);
  vi.spyOn(api, "listApiKeys").mockResolvedValue({ keys: [] } as never);
  vi.spyOn(progress, "pendingProgress").mockResolvedValue({
    reading: 1,
    listening: 0,
    activity: 0,
    deviceOnly: 0,
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-01-02T00:05:00Z"));
  const settings = render(<ConnectionHelp drive={false} />);
  await waitFor(() =>
    expect(settings.container.querySelectorAll("time")).toHaveLength(3),
  );
  const later = "2026-01-02T01:10:00.000Z";
  vi.setSystemTime(new Date(later));
  const account = render(<ConnectionHelp drive={false} />);
  await waitFor(() =>
    expect(account.container.querySelectorAll("time")).toHaveLength(3),
  );
  account.unmount();
  online.mockReturnValue(false);
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
  expect(
    Array.from(settings.container.querySelectorAll("time"), (t) => t.dateTime),
  ).toEqual([later, later, later]);
});

it("rechecks each service without querying the other three", async () => {
  api.setToken("dev:synthetic-services");
  const settings = vi
    .spyOn(api, "getSettings")
    .mockRejectedValueOnce(new ApiError(401, "expired"))
    .mockResolvedValue({ settings: {}, offline: false } as never);
  const pending = vi
    .spyOn(progress, "pendingProgress")
    .mockRejectedValueOnce(Error("temporary"))
    .mockResolvedValue({
      reading: 0,
      listening: 0,
      activity: 0,
      deviceOnly: 0,
    });
  const audio = vi
    .spyOn(api, "getDriveStatus")
    .mockRejectedValueOnce(Error("down"))
    .mockResolvedValue({ connected: true } as never);
  const captions = vi
    .spyOn(api, "listApiKeys")
    .mockResolvedValueOnce({ keys: [] } as never)
    .mockResolvedValue({
      keys: [{ provider: "opensubtitles", exhaustedUntilMs: 0 }],
    } as never);
  render(<ConnectionHelp drive />);
  await waitFor(() =>
    expect(document.querySelectorAll("time")).toHaveLength(4),
  );
  expect(screen.getByText("Sign-in expired")).toBeTruthy();
  expect(screen.getAllByText("Unavailable")).toHaveLength(2);
  const calls = [settings, pending, audio, captions];
  for (const [index, name] of [
    "Account",
    "Progress sync",
    "Audio library",
    "Subtitle service",
  ].entries()) {
    const label = screen.getByText(name);
    fireEvent.click(label);
    fireEvent.click(screen.getByRole("button", { name: "Recheck " + name }));
    await waitFor(() =>
      expect(label.parentElement?.getAttribute("data-connected")).toBe("true"),
    );
    expect(calls.map((call) => call.mock.calls.length)).toEqual(
      calls.map((_, j) => (j <= index ? 2 : 1)),
    );
  }
});
