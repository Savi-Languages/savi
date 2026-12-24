import { afterEach, expect, it, vi } from "vitest";
import { prepareSuccessor } from "./prepareSuccessor";

afterEach(() => vi.useRealTimers());
it(
  "retries a failed download without parallel downloads and keeps the " +
    "successful source alive",
  async () => {
    vi.useFakeTimers();
    const revoke = vi.fn(),
      stage = vi.fn().mockResolvedValue(undefined);
    const resolve = vi
      .fn()
      .mockRejectedValueOnce(Error("offline"))
      .mockResolvedValue({ url: "next", revoke });
    const error = vi.fn();
    const stop = prepareSuccessor(resolve, stage, error);
    await vi.advanceTimersByTimeAsync(0);
    expect(error).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(2000);
    expect(resolve).toHaveBeenCalledTimes(2);
    expect(stage).toHaveBeenCalledWith("next");
    expect(revoke).not.toHaveBeenCalled();
    stop();
    expect(revoke).toHaveBeenCalledOnce();
  },
);
it(
  "cancels retries and disposes an in-flight result when the episode " +
    "changes",
  async () => {
    vi.useFakeTimers();
    let finish!: (value: { url: string; revoke: () => void }) => void;
    const resolve = vi.fn(
      () =>
        new Promise<{ url: string; revoke: () => void }>((r) => (finish = r)),
    );
    const stage = vi.fn(),
      revoke = vi.fn();
    const stop = prepareSuccessor(resolve, stage, vi.fn());
    stop();
    finish({ url: "old", revoke });
    await vi.advanceTimersByTimeAsync(60000);
    expect(stage).not.toHaveBeenCalled();
    expect(resolve).toHaveBeenCalledOnce();
    expect(revoke).toHaveBeenCalledOnce();
  },
);
it(
  "releases rejected staging sources before retrying and bounds retry " +
    "frequency",
  async () => {
    vi.useFakeTimers();
    const revoke = vi.fn();
    const resolve = vi.fn().mockResolvedValue({ url: "next", revoke });
    const stop = prepareSuccessor(
      resolve,
      vi.fn().mockRejectedValue(Error("unavailable")),
      vi.fn(),
    );
    await vi.advanceTimersByTimeAsync(62000);
    expect(resolve.mock.calls.length).toBeLessThan(8);
    expect(revoke).toHaveBeenCalledTimes(resolve.mock.calls.length);
    stop();
    await vi.advanceTimersByTimeAsync(60000);
    expect(revoke).toHaveBeenCalledTimes(resolve.mock.calls.length);
  },
);
