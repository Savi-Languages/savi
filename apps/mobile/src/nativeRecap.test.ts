import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  owner: "alice",
  build: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  remove: vi.fn(),
  read: vi.fn(),
  decode: vi.fn(),
}));
vi.mock("@savi/ui", () => ({
  api: {
    get token() {
      return m.owner;
    },
  },
}));
vi.mock("../../../packages/ui/src/lib/accountSubject", () => ({
  accountSubject: (s: string) => s,
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { convertFileSrc: (s: string) => s },
  registerPlugin: () => ({ buildReel: (...a: unknown[]) => m.build(...a) }),
}));
vi.mock("@capacitor/filesystem", () => ({
  Filesystem: {
    readFile: (...a: unknown[]) => m.read(...a),
    deleteFile: (...a: unknown[]) => m.remove(...a),
    stat: async () => ({ size: 1 }),
  },
}));
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: (...a: unknown[]) => m.get(...a),
    set: (...a: unknown[]) => m.set(...a),
  },
}));
vi.mock("./mediaCache", () => ({
  mobileAudio: async () => ({ url: "file:///source.m4a" }),
  savedOrCached: async () => "",
}));
vi.mock("@ui/lib/readingLocalTools", () => ({
  readingClip: (...a: unknown[]) => m.decode(...a),
}));
import { nativeRecap, nativeStudyClip } from "./nativeRecap";
beforeEach(() => {
  vi.resetAllMocks();
  m.owner = "alice";
  m.get.mockResolvedValue({ value: null });
  m.set.mockResolvedValue(undefined);
  m.remove.mockResolvedValue(undefined);
});
it("decodes only the selected excerpt for Anki and releases it", async () => {
  const url = "file:///episode.m4a";
  const excerpt = "file:///short.m4a";
  m.build.mockResolvedValue({ url: excerpt });
  m.read.mockResolvedValue({ data: btoa("clip") });
  m.decode.mockResolvedValue("wav");
  await expect(nativeStudyClip(url, 23851, 26186)).resolves.toBe("wav");
  expect(m.build).toHaveBeenCalledWith({
    url,
    segments: [{ startMs: 23601, endMs: 26436 }],
  });
  expect(m.read).toHaveBeenCalledWith({ path: excerpt });
  expect(m.decode).toHaveBeenCalledWith(expect.any(Blob), 250, 2585);
  expect(m.remove).toHaveBeenCalledWith({ path: excerpt });
});
it("cleans exported audio if preferences cannot persist it", async () => {
  m.build.mockResolvedValue({ url: "file:///new.m4a" });
  m.get.mockRejectedValue(Error("storage unavailable"));
  await expect(nativeRecap.build({ id: "ep" } as never, [])).rejects.toThrow(
    "storage",
  );
  expect(m.remove).toHaveBeenCalledWith({ path: "file:///new.m4a" });
});
it(
  "never returns or saves a recap " + "completed after account switch",
  async () => {
    m.build.mockImplementation(async () => {
      m.owner = "bob";
      return { url: "file:///new.m4a" };
    });
    await expect(nativeRecap.build({ id: "ep" } as never, [])).rejects.toThrow(
      "Account changed",
    );
    expect(m.set).not.toHaveBeenCalled();
    expect(m.remove).toHaveBeenCalledWith({ path: "file:///new.m4a" });
  },
);
