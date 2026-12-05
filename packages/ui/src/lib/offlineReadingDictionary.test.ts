import { afterEach, expect, it, vi } from "vitest";
import { offlineReadingDictionary } from "./offlineReadingDictionary";

afterEach(() => {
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
  const ready = offlineReadingDictionary.available();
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
