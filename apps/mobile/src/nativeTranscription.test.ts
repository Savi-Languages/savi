import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  owner: "alice",
  valid: true,
  transcribe: vi.fn(),
  verify: vi.fn(),
  remove: vi.fn(),
  download: vi.fn(),
  cancel: vi.fn(),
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
  registerPlugin: () => ({
    transcribe: (...a: unknown[]) => m.transcribe(...a),
    verifyModel: (...a: unknown[]) => m.verify(...a),
    cancel: () => m.cancel(),
  }),
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA", Cache: "CACHE" },
  Filesystem: {
    mkdir: async () => {},
    getUri: async ({ path }: { path: string }) => ({ uri: "file:///" + path }),
    writeFile: async () => {},
    appendFile: async () => {},
    rename: async () => {},
    deleteFile: (...a: unknown[]) => m.remove(...a),
  },
}));
vi.mock("@capacitor/file-transfer", () => ({
  FileTransfer: {
    downloadFile: (...a: unknown[]) => m.download(...a),
    addListener: async () => ({ remove: async () => {} }),
  },
}));
import { nativeTranscription } from "./nativeTranscription";
beforeEach(() => {
  vi.clearAllMocks();
  m.owner = "alice";
  m.valid = true;
  m.remove.mockResolvedValue(undefined);
  m.cancel.mockResolvedValue(undefined);
  m.verify.mockImplementation(async () => ({ valid: m.valid }));
  m.transcribe.mockResolvedValue({
    segments: [{ text: "Hello.", startMs: 0, endMs: 1000 }],
  });
  vi.stubGlobal("document", {
    visibilityState: "visible",
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      async decodeAudioData() {
        return {
          numberOfChannels: 1,
          sampleRate: 16000,
          length: 16000,
          duration: 1,
          getChannelData: () => new Float32Array(16000).fill(0.1),
        };
      }
    },
  );
});
const audio = () => new File(["audio"], "hello.wav");
it("uses a verified cached model offline and removes temporary PCM", async () => {
  const doc = await nativeTranscription.transcribe(
    audio(),
    "en",
    "native-tiny",
    () => {},
    new AbortController().signal,
  );
  expect(doc.sentences[0].text).toBe("Hello.");
  expect(m.download).not.toHaveBeenCalled();
  expect(m.remove).toHaveBeenCalled();
});
it("rejects model corruption before inference", async () => {
  m.valid = false;
  m.download.mockResolvedValue({});
  await expect(
    nativeTranscription.transcribe(
      audio(),
      "en",
      "native-tiny",
      () => {},
      new AbortController().signal,
    ),
  ).rejects.toThrow(/verification/);
  expect(m.transcribe).not.toHaveBeenCalled();
});
it("discards completion after account switch", async () => {
  m.transcribe.mockImplementation(async () => {
    m.owner = "bob";
    return { segments: [{ text: "Hello.", startMs: 0, endMs: 1000 }] };
  });
  await expect(
    nativeTranscription.transcribe(
      audio(),
      "en",
      "native-tiny",
      () => {},
      new AbortController().signal,
    ),
  ).rejects.toThrow(/Account changed/);
  expect(m.remove).toHaveBeenCalled();
});
it("cancels native inference and discards its late completion", async () => {
  const controller = new AbortController();
  m.transcribe.mockImplementation(async () => {
    controller.abort();
    return { segments: [{ text: "Hello.", startMs: 0, endMs: 1000 }] };
  });
  await expect(
    nativeTranscription.transcribe(
      audio(),
      "en",
      "native-tiny",
      () => {},
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(m.cancel).toHaveBeenCalled();
  expect(m.remove).toHaveBeenCalled();
});
it("does no work for an already cancelled import", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    nativeTranscription.transcribe(
      audio(),
      "en",
      "native-tiny",
      () => {},
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(m.verify).not.toHaveBeenCalled();
  expect(m.transcribe).not.toHaveBeenCalled();
});
