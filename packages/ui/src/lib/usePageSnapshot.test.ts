// @vitest-environment jsdom
import { act, renderHook, cleanup } from "@testing-library/react";
import { it, expect, vi, afterEach } from "vitest";
import { clearPageSnapshots, usePageSnapshot } from "./usePageSnapshot";
const env = vi.hoisted(() => ({ account: "learner1" }));
vi.mock("./readingRepository", () => ({
  readingAccountScope: () => env.account,
}));
afterEach(() => {
  cleanup();
  clearPageSnapshots();
  vi.useRealTimers();
});
it("reuses a recent result only for the same account and query", () => {
  const hook = (range: string) => usePageSnapshot("report:" + range, 0);
  const a = renderHook(hook, { initialProps: "7d" });
  act(() => a.result.current[1](27));
  a.unmount();
  const b = renderHook(hook, { initialProps: "7d" });
  expect(b.result.current[0]).toBe(27);
  b.rerender("30d");
  expect(b.result.current[0]).toBe(0);
  env.account = "learner2";
  b.rerender("7d");
  expect(b.result.current[0]).toBe(0);
  env.account = "learner1";
  clearPageSnapshots();
  expect(renderHook(hook, { initialProps: "7d" }).result.current[0]).toBe(0);
});
it("expires old results and drops responses after sign-out", () => {
  vi.useFakeTimers();
  const hook = () => usePageSnapshot("saved", 0);
  const a = renderHook(hook);
  act(() => a.result.current[1](9));
  a.unmount();
  vi.advanceTimersByTime(300001);
  expect(renderHook(hook).result.current[0]).toBe(0);
  clearPageSnapshots();
  act(() => a.result.current[1](11));
  expect(renderHook(hook).result.current[0]).toBe(0);
});
