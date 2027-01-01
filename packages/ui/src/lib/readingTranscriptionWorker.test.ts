import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { transcribeReadingAudio } from "./readingImportMedia";

const decode = vi.fn(async () => ({
  duration: 1,
  length: 4,
  numberOfChannels: 1,
  getChannelData: () => new Float32Array([0, 0.1, -0.1, 0]),
}));
const terminate = vi.fn();
const post = vi.fn();
let emit: (data: unknown) => void;
const done = () => emit({ type: "done", result: { text: "夕食です。" } });
const model = "Xenova/whisper-tiny";
const audio = new File(["sample"], "synthetic.wav");
const run = (status: (value: string) => void, signal: AbortSignal) =>
  transcribeReadingAudio(audio, "ja", model, status, signal);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData = decode;
    },
  );
  vi.stubGlobal(
    "Worker",
    class {
      terminate = terminate;
      onmessage?: (event: { data: unknown }) => void;
      constructor() {
        emit = (data) => this.onmessage?.({ data });
      }
      postMessage = post;
    },
  );
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("cancels in decode progress before reading any audio", async () => {
  const ctl = new AbortController();
  await expect(run(() => ctl.abort(), ctl.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(decode).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});

it("never posts after cancelling from model progress", async () => {
  const ctl = new AbortController();
  const job = run((message) => {
    if (message.startsWith("Loading")) ctl.abort();
  }, ctl.signal);
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  expect(post).not.toHaveBeenCalled();
  expect(terminate).toHaveBeenCalledOnce();
});

it("ignores late progress and completion after cancellation", async () => {
  const ctl = new AbortController();
  const status = vi.fn();
  const job = run(status, ctl.signal);
  await vi.advanceTimersByTimeAsync(1);
  expect(post).toHaveBeenCalledOnce();
  ctl.abort();
  const count = status.mock.calls.length;
  emit({ type: "transcribing" });
  done();
  await expect(job).rejects.toMatchObject({ name: "AbortError" });
  expect(status).toHaveBeenCalledTimes(count);
  expect(terminate).toHaveBeenCalledOnce();
});

it("explains a slow model and keeps the local result", async () => {
  const status = vi.fn();
  const job = run(status, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(31000);
  done();
  expect((await job).sentences[0].text).toBe("夕食です。");
  expect(status).toHaveBeenCalledWith(
    expect.stringMatching(/longer.*transcript/i),
  );
  expect(terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps offline intent through decode on a cache miss", async () => {
  const state = { onLine: false };
  vi.stubGlobal("navigator", state);
  const status = vi.fn();
  const job = run(status, new AbortController().signal);
  state.onLine = true;
  await vi.advanceTimersByTimeAsync(1);
  emit({ type: "download", progress: { status: "initiate" } });
  emit({ type: "error", error: "Offline transcription files missing" });
  await expect(job).rejects.toThrow(/offline.*transcript file/i);
  expect(post.mock.calls[0][0].offline).toBe(true);
  expect(status).not.toHaveBeenCalledWith(expect.stringMatching(/download/i));
  expect(terminate).toHaveBeenCalledOnce();
});

it("cleans up if a progress handler fails", async () => {
  const controller = new AbortController();
  const job = run((message) => {
    if (message.startsWith("Loading")) throw Error("View closed");
  }, controller.signal);
  await expect(job).rejects.toThrow("View closed");
  expect(post).not.toHaveBeenCalled();
  expect(terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("cleans up if transfer to the worker fails", async () => {
  post.mockImplementationOnce(() => {
    throw Error("Worker unavailable");
  });
  await expect(run(vi.fn(), new AbortController().signal)).rejects.toThrow(
    "Worker unavailable",
  );
  expect(terminate).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a fast transcription free of delayed warnings", async () => {
  const status = vi.fn();
  const job = run(status, new AbortController().signal);
  await vi.advanceTimersByTimeAsync(1);
  emit({ type: "transcribing" });
  done();
  expect((await job).sentences[0].text).toBe("夕食です。");
  const count = status.mock.calls.length;
  await vi.advanceTimersByTimeAsync(31000);
  expect(status).toHaveBeenCalledTimes(count);
  expect(terminate).toHaveBeenCalledOnce();
});
