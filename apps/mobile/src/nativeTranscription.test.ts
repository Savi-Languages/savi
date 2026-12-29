import { beforeEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  owner: "alice",
  valid: true,
  transcribe: vi.fn(),
  verify: vi.fn(),
  remove: vi.fn(),
  rename: vi.fn(),
  write: vi.fn(),
  listen: vi.fn(),
  download: vi.fn(),
  cancel: vi.fn(),
  capacity: vi.fn(),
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
    ensureCapacity: (...a: unknown[]) => m.capacity(...a),
  }),
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Data: "DATA", Cache: "CACHE" },
  Filesystem: {
    mkdir: async () => {},
    getUri: async ({ path }: { path: string }) => ({ uri: "file:///" + path }),
    writeFile: (...a: unknown[]) => m.write(...a),
    appendFile: async () => {},
    rename: (...a: unknown[]) => m.rename(...a),
    deleteFile: (...a: unknown[]) => m.remove(...a),
  },
}));
vi.mock("@capacitor/file-transfer", () => ({
  FileTransfer: {
    downloadFile: (...a: unknown[]) => m.download(...a),
    addListener: () => m.listen(),
  },
}));
import { nativeTranscription } from "./nativeTranscription";
beforeEach(() => {
  vi.clearAllMocks();
  m.owner = "alice";
  m.valid = true;
  m.remove.mockResolvedValue(undefined);
  m.listen.mockResolvedValue({ remove: async () => {} });
  m.write.mockResolvedValue(undefined);
  m.rename.mockResolvedValue(undefined);
  m.cancel.mockResolvedValue(undefined);
  m.capacity.mockResolvedValue(undefined);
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
it(
  "uses a verified cached model " + "offline and removes temporary PCM",
  async () => {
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
  },
);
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
it("downloads and verifies compact Tiny in a separate cache file", async () => {
  const modelId = "native-tiny-q5";
  m.verify.mockResolvedValueOnce({ valid: false });
  await nativeTranscription.transcribe(
    audio(),
    "ja",
    modelId,
    () => {},
    new AbortController().signal,
  );
  const filename = "ggml-tiny-q5_1.bin";
  const modelUrl = "file:///models/" + filename;
  expect(m.download).toHaveBeenCalledWith(
    expect.objectContaining({ url: expect.stringContaining("/" + filename) }),
  );
  expect(m.verify).toHaveBeenCalledWith({ modelId, modelUrl });
  expect(m.transcribe).toHaveBeenCalledWith(
    expect.objectContaining({ modelId, modelUrl }),
  );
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

it.each([
  ["native-small", "ggml-small-q5_1.bin"],
  ["native-medium", "ggml-medium-q5_0.bin"],
  ["native-turbo", "ggml-large-v3-turbo-q5_0.bin"],
])(
  "uses the selected %s model and verifies its own cached file",
  async (id, file) => {
    await nativeTranscription.transcribe(
      audio(),
      "ja",
      id,
      () => {},
      new AbortController().signal,
    );
    expect(m.verify).toHaveBeenCalledWith({
      modelId: id,
      modelUrl: `file:///models/${file}`,
    });
    expect(m.transcribe).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: id,
        modelUrl: `file:///models/${file}`,
        lang: "ja",
      }),
    );
    expect(m.download).not.toHaveBeenCalled();
  },
);
it(
  "fails low-memory capacity checks " + "before downloading or running a model",
  async () => {
    m.valid = false;
    m.capacity.mockRejectedValue(Error("Not enough available memory"));
    await expect(
      nativeTranscription.transcribe(
        audio(),
        "ja",
        "native-medium",
        () => {},
        new AbortController().signal,
      ),
    ).rejects.toThrow(/memory/);
    expect(m.download).not.toHaveBeenCalled();
    expect(m.transcribe).not.toHaveBeenCalled();
  },
);

it.each([
  ["native-small", "ggml-small-q5_1.bin"],
  ["native-medium", "ggml-medium-q5_0.bin"],
  ["native-turbo", "ggml-large-v3-turbo-q5_0.bin"],
])(
  "downloads immutable weights for %s and verifies before inference",
  async (id, file) => {
    m.verify
      .mockResolvedValueOnce({ valid: false })
      .mockResolvedValue({ valid: true });
    m.download.mockResolvedValue({});
    await nativeTranscription.transcribe(
      audio(),
      "ja",
      id,
      () => {},
      new AbortController().signal,
    );
    expect(m.capacity).toHaveBeenCalledWith({ modelId: id, download: true });
    expect(m.download).toHaveBeenCalledWith(
      expect.objectContaining({
        url:
          `https://huggingface.co/ggerganov/whisper.cpp/resolve/` +
          `5359861c739e955e79d9a303bcbc70fb988958b1/${file}`,
      }),
    );
    expect(m.verify).toHaveBeenLastCalledWith({
      modelId: id,
      modelUrl: expect.stringMatching(/\.partial$/),
    });
    expect(m.transcribe).toHaveBeenCalledWith(
      expect.objectContaining({
        modelId: id,
        modelUrl: `file:///models/${file}`,
      }),
    );
  },
);

it.each(["cancel", "account", "before install", "before transfer"])(
  "drops pending downloads safely on %s and allows a retry",
  async (stage) => {
    const controller = new AbortController();
    m.verify.mockResolvedValueOnce({ valid: false });
    if (stage === "before transfer")
      m.listen.mockImplementationOnce(async () => {
        controller.abort();
        return { remove: async () => {} };
      });
    else if (stage === "before install")
      m.remove.mockImplementationOnce(async () => controller.abort());
    else
      m.download.mockImplementationOnce(async () => {
        if (stage === "cancel") controller.abort();
        else m.owner = "bob";
      });
    const run = (signal: AbortSignal) =>
      nativeTranscription.transcribe(
        audio(),
        "en",
        "native-tiny",
        () => {},
        signal,
      );
    await expect(run(controller.signal)).rejects.toThrow();
    expect(m.rename).not.toHaveBeenCalled();
    expect(m.write).not.toHaveBeenCalled();
    expect(m.transcribe).not.toHaveBeenCalled();
    expect(m.remove).toHaveBeenCalledWith(
      expect.objectContaining({ path: expect.stringMatching(/\.partial$/) }),
    );
    const transfers = stage === "before transfer" ? 0 : 1;
    expect(m.download).toHaveBeenCalledTimes(transfers);
    m.owner = "alice";
    const doc = await run(new AbortController().signal);
    expect(doc.sentences[0].text).toBe("Hello.");
    expect(m.download).toHaveBeenCalledTimes(transfers);
  },
);
