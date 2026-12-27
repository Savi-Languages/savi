import { expect, it, vi } from "vitest";
import { listeningSync } from "./listeningSync";
import type { EngagementSessionPayload } from "@ui/lib/types";
const session = {
  id: "immutable-id",
  owner: "alice",
  engagedMs: 10000,
} as EngagementSessionPayload & { owner: string };
function setup() {
  const bridge = {
    listeningEvents: vi.fn().mockResolvedValue({ sessions: [session] }),
    acknowledgeListening: vi.fn().mockResolvedValue(undefined),
  };
  const save = vi.fn().mockResolvedValue(undefined);
  let owner = "alice";
  return {
    bridge,
    save,
    setOwner: (value: string) => {
      owner = value;
    },
    sync: listeningSync(bridge, () => owner, save),
  };
}
it(
  "copies stable server IDs before acknowledging, and retries with the " +
    "same ID",
  async () => {
    const s = setup();
    s.bridge.acknowledgeListening.mockRejectedValueOnce(
      Error("bridge disconnected"),
    );
    await expect(s.sync()).rejects.toThrow();
    await s.sync();
    expect(s.save).toHaveBeenCalledTimes(2);
    expect(s.save).toHaveBeenLastCalledWith({
      id: "immutable-id",
      engagedMs: 10000,
    });
    expect(s.save.mock.invocationCallOrder[0]).toBeLessThan(
      s.bridge.acknowledgeListening.mock.invocationCallOrder[0],
    );
  },
);
it("retains native records when durable storage fails", async () => {
  const s = setup();
  s.save.mockRejectedValue(Error("quota"));
  await expect(s.sync()).rejects.toThrow("quota");
  expect(s.bridge.acknowledgeListening).not.toHaveBeenCalled();
});
it("rejects another account and an account switch during read", async () => {
  const s = setup();
  s.bridge.listeningEvents.mockImplementation(async () => {
    s.setOwner("bob");
    return { sessions: [session] };
  });
  await s.sync();
  expect(s.save).not.toHaveBeenCalled();
  expect(s.bridge.acknowledgeListening).not.toHaveBeenCalled();
});
it(
  "does not acknowledge after account " + "switches during durable save",
  async () => {
    const s = setup();
    s.save.mockImplementation(async () => {
      s.setOwner("bob");
    });
    await s.sync();
    expect(s.bridge.acknowledgeListening).not.toHaveBeenCalled();
  },
);
it("serializes concurrent drains", async () => {
  const s = setup();
  await Promise.all([s.sync(), s.sync()]);
  expect(s.save).toHaveBeenCalledOnce();
});
it(
  "does not access the journal " + "without a ready signed-in account",
  async () => {
    const s = setup();
    s.setOwner("");
    await s.sync();
    expect(s.bridge.listeningEvents).not.toHaveBeenCalled();
  },
);
