// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import AiProvidersSection from "./AiProvidersSection";
import ApiKeysSection from "./ApiKeysSection";

const api = vi.hoisted(() => ({
  listApiKeys: vi.fn(),
  getSettings: vi.fn(),
  putSetting: vi.fn(),
  addApiKey: vi.fn(),
  deleteApiKey: vi.fn(),
}));
vi.mock("../lib/instances", () => ({ api }));
vi.mock("../lib/aiSettings", () => ({
  useModelChoices: () => ({ choices: {}, learning: {} }),
}));
beforeEach(() => {
  api.listApiKeys.mockResolvedValue({ keys: [] });
  api.getSettings.mockResolvedValue({ settings: {} });
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("keeps a removed legacy key retired after reopening", async () => {
  const settings: Record<string, { value: unknown }> = {
    openSubtitlesApiKey: { value: "example-1234" },
  };
  api.getSettings.mockImplementation(async () => ({ settings }));
  api.putSetting.mockImplementation(async (name, value) => {
    settings[name] = { value };
    return settings[name];
  });
  let keys = [
    {
      id: "old",
      label: "imported from asbplayer",
      key: "example-1234",
      provider: "opensubtitles",
      exhaustedUntilMs: 0,
    },
  ];
  api.listApiKeys.mockImplementation(async () => ({ keys }));
  api.deleteApiKey.mockImplementation(async () => {
    keys = [];
  });
  api.addApiKey.mockResolvedValue({});
  const first = render(<ApiKeysSection />);
  fireEvent.click(await screen.findByRole("button", { name: /Remove.*1234/ }));
  fireEvent.click(screen.getByRole("button", { name: /Confirm removal/ }));
  await waitFor(() => expect(screen.queryByText("••••1234")).toBeNull());
  first.unmount();
  const reads = api.getSettings.mock.calls.length;
  render(<ApiKeysSection />);
  await waitFor(() =>
    expect(api.getSettings.mock.calls.length).toBeGreaterThan(reads),
  );
  expect(api.deleteApiKey).toHaveBeenCalledWith("old");
  expect(api.addApiKey).not.toHaveBeenCalled();
  expect(settings.openSubtitlesApiKey.value).toBe("example-1234");
});

it("opens key fields on demand and clears a cancelled draft", async () => {
  render(<ApiKeysSection />);
  const add = await screen.findByRole("button", { name: "Add subtitle key" });
  expect(screen.queryByLabelText("OpenSubtitles API key")).toBeNull();
  fireEvent.click(add);
  fireEvent.change(screen.getByLabelText("OpenSubtitles API key"), {
    target: { value: "example-only" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(document.activeElement).toBe(add);
  fireEvent.click(add);
  expect(
    (screen.getByLabelText("OpenSubtitles API key") as HTMLInputElement).value,
  ).toBe("");
  expect(api.addApiKey).not.toHaveBeenCalled();
});

it("retains a failed draft and closes it after retry", async () => {
  api.addApiKey.mockRejectedValueOnce(new Error("Unavailable"));
  api.addApiKey.mockResolvedValueOnce({});
  render(<AiProvidersSection />);
  const add = await screen.findByRole("button", { name: "Add AI key" });
  fireEvent.click(add);
  fireEvent.change(screen.getByLabelText("API key", { exact: true }), {
    target: { value: "example-only" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
  await screen.findByRole("alert");
  expect((screen.getByLabelText("API key") as HTMLInputElement).value).toBe(
    "example-only",
  );
  fireEvent.click(screen.getByRole("button", { name: "Save key" }));
  await screen.findByText("Key added.");
  expect(screen.queryByLabelText("API key", { exact: true })).toBeNull();
  expect(api.addApiKey).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(add);
});

it("shows a removal error and preserves the key for retry", async () => {
  api.listApiKeys.mockResolvedValue({
    keys: [
      {
        provider: "opensubtitles",
        id: "sample",
        key: "sample1234",
        label: "Subtitles",
        exhaustedUntilMs: 0,
        createdAtMs: 1,
      },
    ],
  });
  api.deleteApiKey.mockRejectedValueOnce(new Error("Unavailable"));
  render(<ApiKeysSection />);
  fireEvent.click(await screen.findByRole("button", { name: /Remove.*1234/ }));
  expect(api.deleteApiKey).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Confirm removal/ }));
  await screen.findByRole("alert");
  expect(screen.getByText("••••1234")).toBeTruthy();
  expect(screen.queryByText("sample1234")).toBeNull();
});
