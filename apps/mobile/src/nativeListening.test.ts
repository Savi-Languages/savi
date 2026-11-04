// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  api: { token: "dev:alice", getJson: vi.fn() },
  enqueue: vi.fn(),
  drain: vi.fn(),
  read: vi.fn(),
  ack: vi.fn(),
  configure: vi.fn(),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android" },
  registerPlugin: () => ({
    listeningEvents: mocks.read,
    acknowledgeListening: mocks.ack,
  }),
}));
vi.mock("../../../packages/ui/src/lib/instances", () => ({
  api: mocks.api,
  queue: { enqueue: mocks.enqueue },
  drainSoon: mocks.drain,
}));
vi.mock("../../../packages/ui/src/lib/playbackElement", () => ({
  configureNativeListeningTime: mocks.configure,
  configureNativeHeard: vi.fn(),
}));
import { installNativeListening } from "./nativeListening";
let stop = () => {};
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  mocks.api.token = "dev:alice";
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    value: {},
  });
  mocks.api.getJson.mockResolvedValue({});
  mocks.read.mockResolvedValue({ sessions: [] });
  mocks.ack.mockResolvedValue(undefined);
  mocks.enqueue.mockResolvedValue(undefined);
});
afterEach(() => {
  stop();
  vi.useRealTimers();
});
it(
  "does not read or upload anything at module import before the account " +
    "gate mounts",
  () => {
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
  },
);
it(
  "requires the mounted owner and removes reconciliation when the account " +
    "unmounts",
  async () => {
    stop = installNativeListening("alice");
    await vi.waitFor(() => expect(mocks.drain).toHaveBeenCalledOnce());
    stop();
    mocks.read.mockClear();
    mocks.drain.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    window.dispatchEvent(new Event("online"));
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
  },
);
it(
  "cannot save or acknowledge a journal response arriving after the gate " +
    "closes",
  async () => {
    let resolve!: (value: unknown) => void;
    mocks.read.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    stop = installNativeListening("alice");
    stop();
    resolve({ sessions: [{ owner: "alice", id: "stable", engagedMs: 6000 }] });
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.ack).not.toHaveBeenCalled();
    expect(mocks.drain).not.toHaveBeenCalled();
  },
);
