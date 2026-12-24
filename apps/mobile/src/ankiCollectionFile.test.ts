import { afterEach, it, expect, vi } from "vitest";
import { readAnkiCollectionFile } from "./ankiCollectionFile";
afterEach(() => vi.unstubAllGlobals());
it(
  "cancels and terminates the parser " + "without publishing its later result",
  async () => {
    let worker: any;
    vi.stubGlobal(
      "Worker",
      class {
        onmessage: any;
        onerror: any;
        terminate = vi.fn();
        postMessage = vi.fn();
        constructor() {
          worker = this;
        }
      },
    );
    const controller = new AbortController(),
      pending = readAnkiCollectionFile(
        new File(["fixture"], "collection.colpkg"),
        controller.signal,
      );
    await vi.waitFor(() => expect(worker?.postMessage).toHaveBeenCalled());
    controller.abort();
    await expect(pending).rejects.toThrow("cancelled");
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  },
);
it(
  "rejects deck packages and oversized " + "files before creating a worker",
  async () => {
    const constructor = vi.fn();
    vi.stubGlobal("Worker", constructor);
    await expect(
      readAnkiCollectionFile(
        new File(["fixture"], "deck.apkg"),
        new AbortController().signal,
      ),
    ).rejects.toThrow("full collection");
    const file = new File(["fixture"], "collection.colpkg");
    Object.defineProperty(file, "size", { value: 65 * 1024 * 1024 });
    await expect(
      readAnkiCollectionFile(file, new AbortController().signal),
    ).rejects.toThrow("64 MB");
    expect(constructor).not.toHaveBeenCalled();
  },
);
it("terminates a stalled parser after the time limit", async () => {
  vi.useFakeTimers();
  let worker: any;
  vi.stubGlobal(
    "Worker",
    class {
      onmessage: any;
      onerror: any;
      terminate = vi.fn();
      postMessage = vi.fn();
      constructor() {
        worker = this;
      }
    },
  );
  try {
    const pending = readAnkiCollectionFile(
      new File(["fixture"], "collection.colpkg"),
      new AbortController().signal,
    );
    await vi.waitFor(() => expect(worker?.postMessage).toHaveBeenCalled());
    const result = expect(pending).rejects.toThrow("too long");
    await vi.advanceTimersByTimeAsync(30000);
    await result;
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
