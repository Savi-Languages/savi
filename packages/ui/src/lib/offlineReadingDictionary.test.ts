import { hasReadingLexicon } from "./readingLexiconStorage";
import { afterEach, expect, it, vi } from "vitest";
import { offlineReadingDictionary } from "./offlineReadingDictionary";

vi.mock("./readingLexiconStorage", () => ({ hasReadingLexicon: vi.fn() }));

afterEach(() => {
  vi.mocked(hasReadingLexicon).mockReset();
  offlineReadingDictionary.cancel();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("gives a cold dictionary time to load", async () => {
  vi.useFakeTimers();
  const terminate = vi.fn();
  let respond!: () => void;
  vi.stubGlobal(
    "Worker",
    class {
      onmessage!: (event: { data: { id: number; result: boolean } }) => void;
      terminate = terminate;
      postMessage({ id }: { id: number }) {
        respond = () => this.onmessage({ data: { id, result: true } });
      }
    },
  );
  vi.mocked(hasReadingLexicon).mockResolvedValue(true);
  const ready = offlineReadingDictionary.lookup("ja", "雨");
  await vi.advanceTimersByTimeAsync(15_000);
  expect(terminate).not.toHaveBeenCalled();
  respond();
  await expect(ready).resolves.toBe(true);

  const stalled = expect(
    offlineReadingDictionary.lookup("ja", "雨"),
  ).rejects.toThrow("stopped responding");
  await vi.advanceTimersByTimeAsync(10_001);
  await stalled;
  expect(terminate).toHaveBeenCalledOnce();
});

it("keeps a retried install alive after a late worker error", async () => {
  type Reply = { data: { id: number; result: boolean } };
  class StubWorker {
    onmessage!: (event: Reply) => void;
    onerror!: () => void;
    id = -1;
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
    postMessage(message: { id: number }) {
      this.id = message.id;
    }
    finish() {
      this.onmessage({ data: { id: this.id, result: true } });
    }
  }
  const workers: StubWorker[] = [];
  vi.stubGlobal("Worker", StubWorker);
  vi.stubGlobal("document", { baseURI: "https://reader.test/" });
  const first = offlineReadingDictionary.install();
  expect(workers).toHaveLength(1);
  offlineReadingDictionary.cancel();
  expect(offlineReadingDictionary.status().state).toBe("cancelled");
  const second = offlineReadingDictionary.install();
  await first;
  workers[0].onerror();
  expect(offlineReadingDictionary.status().state).toBe("downloading");
  expect(workers[1].terminate).not.toHaveBeenCalled();
  workers[1].finish();
  await second;
  expect(offlineReadingDictionary.status().state).toBe("ready");
  const removal = offlineReadingDictionary.remove();
  expect(offlineReadingDictionary.status().state).toBe("removing");
  await offlineReadingDictionary.install();
  expect(offlineReadingDictionary.status().state).toBe("removing");
  workers[1].finish();
  await removal;
  expect(offlineReadingDictionary.status().state).toBe("missing");
});

it("skips the worker when the pack is missing", async () => {
  const start = vi.fn();
  vi.stubGlobal("Worker", start);
  vi.mocked(hasReadingLexicon).mockResolvedValue(false);
  await expect(
    Promise.all([
      offlineReadingDictionary.lookup("ja", "雨"),
      offlineReadingDictionary.longest("雨が"),
    ]),
  ).resolves.toEqual([null, null]);
  expect(hasReadingLexicon).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
});
