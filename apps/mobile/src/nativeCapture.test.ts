import { afterEach, beforeEach, expect, it, vi } from "vitest";
const native = vi.hoisted(() => ({ platform: "ios", audio: vi.fn() }));
vi.mock("@capacitor/core", () => ({
  Capacitor: {
    getPlatform: () => native.platform,
    convertFileSrc: (url: string) =>
      url.replace("file://", "capacitor://localhost/_capacitor_file_"),
  },
  registerPlugin: () => ({ audio: native.audio }),
}));
function wav() {
  const bytes = new Uint8Array(48),
    v = new DataView(bytes.buffer);
  for (const [offset, text] of [
    [0, "RIFF"],
    [8, "WAVEfmt "],
    [36, "data"],
  ] as const)
    bytes.set(new TextEncoder().encode(text), offset);
  v.setUint32(4, 40, true);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 16000, true);
  v.setUint32(28, 32000, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  v.setUint32(40, 4, true);
  return bytes;
}
beforeEach(() => {
  vi.resetModules();
  native.platform = "ios";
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
  expect(fetch).not.toHaveBeenCalled();
});
