// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../lib/instances";
import { checkMix, type Copy, type SavedMix } from "../lib/offlineMix";
import { packMix, unpackMix } from "../lib/offlineMixTransfer";
import { sha256Hex } from "../lib/sha256";
import MixTransfer from "./MixTransfer";

vi.mock("../lib/instances", () => ({
  api: { getSettings: vi.fn(), putSetting: vi.fn() },
}));
vi.mock("../lib/offlineMix", () => ({ checkMix: vi.fn() }));
vi.mock("../lib/offlineMixTransfer", () => ({
  packMix: vi.fn(),
  unpackMix: vi.fn(),
}));

const local: SavedMix = {
  mix: {
    clips: [{ source: "secret", start: 1000, end: 4000, saved: true }],
    saved: 3000,
    total: 3000,
    missing: 0,
  },
  position: { index: 0, offset: 90 },
};
const received = { ...local, position: { index: 0, offset: 125 } };
const props = {
  saved: local,
  apply: vi.fn(),
  owner: "qa",
  lang: "ja",
  disabled: false,
  ready: [] as Copy[],
};
const row = { value: "packed", version: 1, updatedAtMs: 123 };
const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
};
function mount() {
  const view = render(<MixTransfer {...props} />);
  fireEvent.click(screen.getByText("Continue on another device"));
  return view;
}
const read = vi.mocked(api.getSettings);
const write = vi.mocked(api.putSetting);
beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue({ settings: {} });
  write.mockResolvedValue(row);
  vi.mocked(packMix).mockResolvedValue("packed");
  vi.mocked(unpackMix).mockResolvedValue(received);
});
afterEach(cleanup);

it.each([0, 3])("only one device can save over version %i", async (base) => {
  const key = "offlineMix1_" + sha256Hex("ja").slice(0, 24);
  const initial = { ...row, version: base };
  // Both devices finish reading the same snapshot before either PUT.
  read.mockResolvedValue({ settings: base ? { [key]: initial } : {} });
  let version = base;
  write.mockImplementation(
    async (_key, value, updatedAtMs, expected?: number) => {
      if (expected !== undefined && expected !== version)
        throw Object.assign(Error("Conflict"), { status: 409 });
      return { value, updatedAtMs, version: ++version };
    },
  );
  vi.mocked(packMix)
    .mockResolvedValueOnce("left")
    .mockResolvedValueOnce("right");
  render(<MixTransfer {...props} />);
  render(<MixTransfer {...props} />);
  for (const el of screen.getAllByText("Continue on another device"))
    fireEvent.click(el);
  const both = (name: string) =>
    act(async () => {
      for (const button of screen.getAllByRole("button", { name }))
        fireEvent.click(button);
    });
  await both("Save to account");
  if (base) await both("Replace account mix");
  expect(write).toHaveBeenCalledTimes(2);
  expect(version).toBe(base + 1);
  expect(screen.getAllByText(/position saved to your account/)).toHaveLength(1);
  expect(screen.getByText(/account mix changed/)).toBeTruthy();
});

it("preserves the local copy on a server without safe saves", async () => {
  mount();
  write.mockRejectedValueOnce(
    Object.assign(Error("Unsupported"), { status: 404 }),
  );
  await click("Save to account");
  expect(screen.getByText(/unavailable on this server/)).toBeTruthy();
  expect(write).toHaveBeenCalledOnce();
  expect(props.apply).not.toHaveBeenCalled();
});

it("waits for consent before replacing either device's copy", async () => {
  const view = mount();
  expect(read).not.toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  await click("Save to account");
  expect(write).toHaveBeenCalledOnce();
  const [key, sent] = write.mock.calls[0];
  expect(key).toMatch(/^offlineMix1_[a-f0-9]{24}$/);
  expect(sent).toBe("packed");
  expect(read).toHaveBeenCalledWith("offlineMix", { fresh: "after-pending" });
  read.mockResolvedValue({ settings: { [key]: row } });
  await click("Save to account");
  expect(write).toHaveBeenCalledOnce();
  await click("Cancel");
  await click("Load from account");
  expect(props.apply).not.toHaveBeenCalled();
  await click("Replace local mix");
  expect(props.apply).toHaveBeenCalledWith(received);
  view.rerender(<MixTransfer {...props} saved={received} />);
  expect(screen.getByText("Mix and position loaded.")).toBeTruthy();
  expect(write).toHaveBeenCalledOnce();
});

it("refuses cached settings and newer positions during transfer", async () => {
  mount();
  read.mockResolvedValueOnce({ settings: {}, offline: true });
  await click("Save to account");
  expect(write).not.toHaveBeenCalled();
  await click("Save to account");
  const [key] = write.mock.calls[0];
  read.mockResolvedValue({ settings: { [key]: row } });
  await click("Save to account");
  const newer = { settings: { [key]: { ...row, version: 2 } } };
  read.mockResolvedValue(newer);
  await click("Replace account mix");
  expect(write).toHaveBeenCalledOnce();
  expect(screen.getByText(/account mix changed/)).toBeTruthy();
  await click("Load from account");
  read.mockResolvedValueOnce(newer).mockResolvedValue({ settings: {} });
  await click("Replace local mix");
  expect(props.apply).not.toHaveBeenCalled();
  expect(screen.getByText(/account mix changed/)).toBeTruthy();
});

it("keeps the local cursor if playback moves during verification", async () => {
  const view = mount();
  await click("Save to account");
  const [key] = write.mock.calls[0];
  read.mockResolvedValue({ settings: { [key]: row } });
  let finish!: () => void;
  vi.mocked(unpackMix).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve(received);
      }),
  );
  await click("Load from account");
  await click("Replace local mix");
  view.rerender(<MixTransfer {...props} saved={{ ...local }} />);
  await act(async () => finish());
  expect(props.apply).not.toHaveBeenCalled();
});

it("guards a late account switch and checks the winning row", async () => {
  mount();
  vi.mocked(packMix).mockImplementationOnce(async () => {
    vi.mocked(checkMix).mockImplementationOnce(() => {
      throw Error("Account changed");
    });
    return "packed";
  });
  await click("Save to account");
  expect(write).not.toHaveBeenCalled();
  write.mockResolvedValue({ ...row, value: "another device" });
  await click("Save to account");
  expect(screen.getByText(/account mix changed/)).toBeTruthy();
});
