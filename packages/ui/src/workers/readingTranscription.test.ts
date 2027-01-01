import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { env, pipeline } = vi.hoisted(() => ({
  env: {
    version: "3.8.1",
    allowLocalModels: false,
    allowRemoteModels: true,
    backends: { onnx: { wasm: {} as Record<string, unknown> } },
  },
  pipeline: vi.fn(),
}));
vi.mock("@huggingface/transformers", () => ({ env, pipeline }));

const url =
  "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1/dist/" +
  "ort-wasm-simd-threaded.jsep.wasm";
const runtime = readFileSync(
  new URL(
    "../../node_modules/@huggingface/transformers/dist/" +
      "ort-wasm-simd-threaded.jsep.wasm",
    import.meta.url,
  ),
);
const response = () => new Response(new Uint8Array(runtime));
const network = vi.fn();
const cache = { match: vi.fn(), put: vi.fn() };
const open = vi.fn();
const send = vi.fn();
const transcribe = Object.assign(vi.fn(), { dispose: vi.fn() });
const model = "Xenova/whisper-tiny";
const audio = new Float32Array([0, 0.1, 0.2]);

async function run(offline: boolean, id = model) {
  await self.onmessage!(
    new MessageEvent("message", {
      data: { audio, model: id, lang: "ja", offline },
    }),
  );
}

beforeEach(async () => {
  vi.resetModules();
  vi.stubGlobal("self", {
    postMessage: send,
    navigator: { onLine: true },
    fetch: network,
    caches: { open },
  });
  env.allowLocalModels = false;
  env.allowRemoteModels = true;
  env.backends.onnx.wasm = { wasmPaths: "https://cdn.example.invalid/" };
  open.mockResolvedValue(cache);
  cache.match.mockResolvedValue(undefined);
  cache.put.mockResolvedValue(undefined);
  pipeline.mockResolvedValue(transcribe);
  transcribe.mockResolvedValue({ text: "夕食です。" });
  await import("./readingTranscription.worker");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("rejects an unknown model before any file access", async () => {
  await run(false, "not-a-model");
  expect(send).toHaveBeenCalledWith({
    type: "error",
    error: "Unsupported transcription model.",
  });
  expect(open).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  expect(pipeline).not.toHaveBeenCalled();
});

it("caches the verified runtime on explicit online transcription", async () => {
  network.mockResolvedValue(response());
  await run(false);
  expect(network).toHaveBeenCalledWith(url);
  expect(cache.put).toHaveBeenCalledWith(url, expect.any(Response));
  expect(env.allowRemoteModels).toBe(true);
  expect(transcribe).toHaveBeenCalledWith(audio, expect.anything());
  expect(transcribe.dispose).toHaveBeenCalledOnce();
});

it("keeps online transcription when storage is unavailable", async () => {
  open.mockRejectedValue(new Error("Private browsing"));
  await run(false);
  expect(env.allowRemoteModels).toBe(true);
  expect(transcribe).toHaveBeenCalledOnce();
});

it.each(["absent", "corrupt", "inaccessible"])(
  "stops before loading a model when its offline runtime is %s",
  async (problem) => {
    if (problem === "corrupt") cache.match.mockResolvedValue(new Response("x"));
    if (problem === "inaccessible") open.mockRejectedValue(Error("Denied"));
    await run(true);
    expect(send).toHaveBeenCalledWith({
      type: "error",
      error: expect.stringMatching(/offline/i),
    });
    expect(network).not.toHaveBeenCalled();
    expect(pipeline).not.toHaveBeenCalled();
  },
);

it("uses cached bytes and the embedded loader offline", async () => {
  cache.match.mockResolvedValue(response());
  await run(true);
  expect(network).not.toHaveBeenCalled();
  expect(cache.match).toHaveBeenCalledWith(url);
  expect(env.allowRemoteModels).toBe(false);
  expect(env.allowLocalModels).toBe(true);
  const wasm = env.backends.onnx.wasm;
  expect(wasm.wasmPaths).toEqual({});
  expect(wasm.numThreads).toBe(1);
  expect((wasm.wasmBinary as ArrayBuffer).byteLength).toBe(runtime.length);
  expect((await self.fetch("/models/missing")).status).toBe(404);
  expect(network).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith({
    type: "done",
    result: { text: "夕食です。" },
  });
});

it("also checks the connection when the worker receives audio", async () => {
  Object.defineProperty(self.navigator, "onLine", { value: false });
  await run(false);
  expect(pipeline).not.toHaveBeenCalled();
  expect(network).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith({
    type: "error",
    error: expect.stringMatching(/offline/i),
  });
});

it("never caches or runs a damaged online download", async () => {
  network.mockResolvedValue(new Response("truncated"));
  await run(false);
  expect(cache.put).not.toHaveBeenCalled();
  expect(pipeline).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledWith({
    type: "error",
    error: expect.stringMatching(/download/),
  });
});

it("recovers online after cache damage even when storage is full", async () => {
  cache.match.mockResolvedValue(new Response("truncated"));
  network.mockResolvedValue(response());
  cache.put.mockRejectedValue(Error("Storage full"));
  await run(false);
  expect(network).toHaveBeenCalledWith(url);
  expect(transcribe).toHaveBeenCalledOnce();
});

it("reports missing weights when only the runtime is cached", async () => {
  cache.match.mockResolvedValue(response());
  pipeline.mockRejectedValue(Error("local_files_only=true, file missing"));
  await run(true);
  expect(pipeline).toHaveBeenCalledWith(
    "automatic-speech-recognition",
    model,
    expect.objectContaining({ local_files_only: true }),
  );
  expect(send).toHaveBeenCalledWith({
    type: "error",
    error: "Offline transcription files missing",
  });
  expect(network).not.toHaveBeenCalled();
});
