import { beforeEach, expect, it, vi } from "vitest";
import { applyListening, speechModel } from "./listeningDevice";

const call = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: call }));
beforeEach(() => {
  call.mockReset();
});

it.each([
  ["yes", "external", "yes"],
  ["yes", "installed", "no"],
  ["yes", "missing", "no"],
  ["managed", "installed", "no"],
  ["managed:one", "installed", "managed:one"],
  ["managed:one", "restart", "no"],
  ["managed:one", "external", "no"],
  ["managed:one", "installing", "no"],
  ["managed:one", "unsupported", "no"],
])("restores %s for %s as %s", async (saved, state, expected) => {
  call.mockResolvedValueOnce({ state, installId: "one" });
  expect(await applyListening(true, saved)).toBe(expected);
  expect(call.mock.calls).toEqual([
    ["manage_speech_model", { action: "status" }],
    [
      "set_background_listening",
      {
        enabled: expected !== "no",
        ...(expected === "managed:one" ? { installId: "one" } : {}),
      },
    ],
  ]);
});

it("requires fresh consent after another account reinstalls", async () => {
  call.mockResolvedValueOnce({ state: "installed", installId: "second" });
  expect(await applyListening(true, "managed:first")).toBe("no");
  call.mockResolvedValueOnce({ state: "installed", installId: "second" });
  expect(await applyListening(true, "managed:second")).toBe("managed:second");
});

it("stops without a model or a status check", async () => {
  expect(await applyListening(false)).toBe("no");
  expect(call.mock.calls).toEqual([
    ["set_background_listening", { enabled: false }],
  ]);
});

it("never installs a missing file when the switch is used", async () => {
  call.mockResolvedValueOnce({ state: "missing" });
  await expect(applyListening(true)).rejects.toThrow("unavailable");
  expect(call.mock.calls).toEqual([
    ["manage_speech_model", { action: "status" }],
  ]);
});

it("keeps install and listening separate", async () => {
  call.mockResolvedValue({ state: "installed", installId: "new" });
  await speechModel("install");
  expect(call.mock.calls).toEqual([
    ["manage_speech_model", { action: "install" }],
  ]);
  expect(await applyListening(true)).toBe("managed:new");
  expect(call).toHaveBeenLastCalledWith("set_background_listening", {
    enabled: true,
    installId: "new",
  });
});
