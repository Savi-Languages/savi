// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
const m = vi.hoisted(() => ({
  api: { token: "dev:alice", getJson: vi.fn() },
  enqueue: vi.fn().mockResolvedValue(undefined),
  drain: vi.fn(),
  heard: vi.fn(),
  ack: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: () => "android" },
  registerPlugin: () => ({
    listeningEvents: async () => ({ sessions: [] }),
    acknowledgeListening: vi.fn(),
    heardEvents: m.heard,
    acknowledgeHeard: m.ack,
  }),
}));
vi.mock("../../../packages/ui/src/lib/instances", () => ({
  api: m.api,
  queue: { enqueue: m.enqueue },
  drainSoon: m.drain,
}));
vi.mock("../../../packages/ui/src/lib/playbackElement", () => ({
  configureNativeListeningTime: vi.fn(),
  configureNativeHeard: vi.fn(),
}));
afterEach(() => vi.unstubAllEnvs());
it(
  "mounts native words only behind the account gate and copies exact IDs " +
    "into the durable queue",
  async () => {
    vi.stubEnv("VITE_SAVI_MOBILE_QA", "1");
    vi.resetModules();
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: {},
    });
    m.heard.mockResolvedValue({
      events: [
        {
          owner: "alice",
          eventId: "heard-stable",
          text: "猫",
          lang: "ja",
          occurredAtMs: 123,
        },
      ],
    });
    const { installNativeListening } = await import("./nativeListening");
    expect(m.heard).not.toHaveBeenCalled();
    const stop = installNativeListening("alice");
    try {
      await vi.waitFor(() =>
        expect(m.ack).toHaveBeenCalledWith({
          owner: "alice",
          ids: ["heard-stable"],
        }),
      );
      expect(m.enqueue).toHaveBeenCalledWith(
        "heardText",
        {
          eventId: "heard-stable",
          text: "猫",
          lang: "ja",
          occurredAtMs: 123,
          requireReceipt: true,
        },
        { id: "heard-stable", ts: 123 },
      );
      expect(m.drain).toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);

it(
  "normal Android retains native words until the server advertises receipt " +
    "support",
  async () => {
    vi.stubEnv("VITE_SAVI_MOBILE_QA", "0");
    vi.resetModules();
    vi.clearAllMocks();
    m.api.getJson.mockResolvedValue({});
    m.heard.mockResolvedValue({ events: [] });
    const { installNativeListening } = await import("./nativeListening");
    const stop = installNativeListening("alice");
    try {
      await vi.waitFor(() =>
        expect(m.api.getJson).toHaveBeenCalledWith("/v2/info"),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(m.heard).not.toHaveBeenCalled();
      expect(m.enqueue).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  },
);
it(
  "normal Android drains receipt-safe native words after backend " +
    "capability verification",
  async () => {
    vi.stubEnv("VITE_SAVI_MOBILE_QA", "0");
    vi.resetModules();
    vi.clearAllMocks();
    m.api.getJson.mockResolvedValue({ capabilities: { heardOnceV1: true } });
    m.heard.mockResolvedValue({ events: [] });
    const { installNativeListening } = await import("./nativeListening");
    const stop = installNativeListening("alice");
    try {
      await vi.waitFor(() =>
        expect(m.heard).toHaveBeenCalledWith({ owner: "alice" }),
      );
    } finally {
      stop();
    }
  },
);
