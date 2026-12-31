import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { wav } from "./nativeCapture.testFixtures";
const native = vi.hoisted(() => ({ platform: "ios", audio: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: () => native.platform,
    convertFileSrc: (url: string) =>
      url.replace("file://", "capacitor://localhost/_capacitor_file_"),
  },
  registerPlugin: () => ({ audio: native.audio }),
}));
beforeEach(() => {
  vi.resetModules();
  native.platform = "ios";
  native.audio.mockReset();
  native.audio.mockResolvedValue({ url: "file:///private/qa.wav" });
});
afterEach(() => vi.unstubAllGlobals());
it(
  "opens iOS local media with a range response instead of a status-less " +
    "URLResponse",
  async () => {
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      new Headers(init?.headers).get("range") === "bytes=0-"
        ? new Response(wav(), { status: 206 })
        : { ok: false, status: 0, arrayBuffer: async () => wav().buffer },
    );
    vi.stubGlobal("fetch", fetch);
    const { captureFile } = await import("./nativeCapture");
    const file = await captureFile("qa", "id", new AbortController().signal, 3);
    expect(file.name).toBe("Device recording - Part 3.wav");
    expect(file.size).toBe(48);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(wav());
  },
);
it("preserves the Android local-file read path", async () => {
  native.platform = "android";
  const fetch = vi.fn(
    async (_url: string, _init?: RequestInit) => new Response(wav()),
  );
  vi.stubGlobal("fetch", fetch);
  const { captureFile } = await import("./nativeCapture");
  await captureFile("qa", "id", new AbortController().signal);
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).has("range")).toBe(
    false,
  );
});
it("rejects missing and truncated recordings", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(new Response("missing", { status: 404 }))
    .mockResolvedValueOnce(new Response(wav().slice(0, 46), { status: 206 }));
  vi.stubGlobal("fetch", fetch);
  const { captureFile } = await import("./nativeCapture");
  await expect(
    captureFile("qa", "id", new AbortController().signal),
  ).rejects.toThrow("could not be opened");
  await expect(
    captureFile("qa", "id", new AbortController().signal),
  ).rejects.toThrow("no usable audio");
});
it("does not read stale audio after cancellation", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const abort = new AbortController();
  abort.abort();
  const { captureFile } = await import("./nativeCapture");
  await expect(captureFile("qa", "id", abort.signal)).rejects.toThrow();
  expect(native.audio).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("recovers the last Android samples in an interrupted part", async () => {
  native.platform = "android";
  const raw = wav();
  raw.set([12, 34, 56, 78], 44);
  const expected = raw.slice();
  const view = new DataView(raw.buffer);
  view.setUint32(4, 36, true);
  view.setUint32(40, 0, true);
  vi.stubGlobal("fetch", async () => new Response(raw));
  const { captureFile } = await import("./nativeCapture");
  const signal = new AbortController().signal;
  const file = await captureFile("qa", "id", signal, 2, "interrupted");
  expect(file.name).toBe("Device recording - Part 2.wav");
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(expected);
  expect(view.getUint32(40, true)).toBe(0);
  await expect(captureFile("qa", "id", signal, 2, "ready")).rejects.toThrow(
    "no usable audio",
  );
});

it.each([
  ["ios", "interrupted", 0],
  ["android", "interrupted", 0],
  ["ios", "error", 3],
  ["android", "error", 3],
] as const)(
  "checks recovered %s %s samples for silence",
  async (platform, state, level) => {
    native.platform = platform;
    const bytes = new Uint8Array(32044);
    bytes.set(wav());
    const header = new DataView(bytes.buffer);
    const stale = platform === "android" && state === "interrupted";
    const size = stale ? 0 : 32000;
    header.setUint32(4, 36 + size, true);
    header.setUint32(40, size, true);
    const samples = new Int16Array(bytes.buffer, 44);
    samples.fill(level);
    vi.stubGlobal("fetch", async () => new Response(bytes));
    const { captureFile } = await import("./nativeCapture");
    const read = () =>
      captureFile("qa", "id", new AbortController().signal, 1, state);
    await expect(read()).rejects.toThrow(/No audible audio/);
    samples.fill(-4);
    await expect(read()).resolves.toMatchObject({ size: bytes.length });
    expect(header.getUint32(40, true)).toBe(size);
  },
);

it.each([
  ["inconsistent", 40, 0, 1, 48],
  ["truncated", 42, 6, 1, 48],
  ["stereo", 36, 0, 2, 48],
  ["odd checkpoint", 37, 1, 1, 48],
  ["odd payload", 36, 0, 1, 47],
  ["empty", 36, 0, 1, 44],
] as const)(
  "rejects %s interrupted data",
  async (_, riff, size, channels, n) => {
    native.platform = "android";
    const raw = wav().slice(0, n);
    const view = new DataView(raw.buffer);
    view.setUint32(4, riff, true);
    view.setUint32(40, size, true);
    view.setUint16(22, channels, true);
    vi.stubGlobal("fetch", async () => new Response(raw));
    const { captureFile } = await import("./nativeCapture");
    const signal = new AbortController().signal;
    await expect(
      captureFile("qa", "id", signal, 1, "interrupted"),
    ).rejects.toThrow("no usable audio");
  },
);

it("ignores a bridge reply received after cancellation", async () => {
  const ctrl = new AbortController();
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const { captureFile } = await import("./nativeCapture");
  const pending = captureFile("qa", "id", ctrl.signal);
  ctrl.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(native.audio).toHaveBeenCalledOnce();
  expect(fetch).not.toHaveBeenCalled();
});
