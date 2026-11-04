import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  chunks: [] as string[],
  remove: vi.fn().mockResolvedValue(undefined),
  write: vi.fn(),
  append: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { convertFileSrc: (src: string) => src },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Cache: "CACHE" },
  Filesystem: {
    writeFile: mocks.write,
    appendFile: mocks.append,
    deleteFile: mocks.remove,
    getUri: async ({ path }: { path: string }) => ({ uri: "file:///" + path }),
  },
}));
import { materializeAudio } from "./materializeAudio";
beforeEach(() => {
  vi.clearAllMocks();
  mocks.chunks = [];
  mocks.write.mockImplementation(async ({ data }) => {
    mocks.chunks.push(data);
  });
  mocks.append.mockImplementation(async ({ data }) => {
    mocks.chunks.push(data);
  });
});
it(
  "materializes imported audio with bounded messages and deletes its " +
    "disposable copy",
  async () => {
    const bytes = new Uint8Array(170000).map((_, i) => i % 255);
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(new Blob([bytes], { type: "audio/mpeg" })),
        ),
    );
    const source = await materializeAudio("blob:synthetic");
    expect(source.url).toMatch(/\.mp3$/);
    expect(mocks.chunks.length).toBe(3);
    expect(mocks.chunks.every((c) => c.length < 90000)).toBe(true);
    expect(
      Uint8Array.from(
        mocks.chunks.flatMap((c) =>
          Array.from(atob(c), (s) => s.charCodeAt(0)),
        ),
      ),
    ).toEqual(bytes);
    await source.dispose();
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  },
);
it(
  "removes incomplete media when a " + "source is replaced during import",
  async () => {
    let current = true;
    mocks.write.mockImplementation(async () => {
      current = false;
    });
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response(new Blob([new Uint8Array(100000)]))),
    );
    await expect(
      materializeAudio("blob:synthetic", () => current),
    ).rejects.toThrow("source changed");
    expect(mocks.append).not.toHaveBeenCalled();
    expect(mocks.remove).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  },
);
it("bypasses native HTTP for a WebView-owned blob URL", async () => {
  const native = vi.fn().mockRejectedValue(Error("unsupported blob protocol"));
  const browser = vi.fn().mockResolvedValue(new Response(new Blob(["test"])));
  vi.stubGlobal("fetch", native);
  vi.stubGlobal("CapacitorWebFetch", browser);
  const source = await materializeAudio("blob:local");
  expect(native).not.toHaveBeenCalled();
  expect(browser).toHaveBeenCalledWith("blob:local");
  expect(browser.mock.contexts[0]).toBe(globalThis);
  await source.dispose();
  vi.unstubAllGlobals();
});
