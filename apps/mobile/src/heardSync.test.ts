import { expect, it, vi } from "vitest";
import { heardSync } from "./heardSync";
const row = {
  owner: "alice",
  eventId: "native-id",
  lang: "ja",
  text: "猫",
  occurredAtMs: 123,
};
function setup() {
  const bridge = {
    heardEvents: vi.fn().mockResolvedValue({ events: [row] }),
    acknowledgeHeard: vi.fn().mockResolvedValue(undefined),
  };
  const save = vi.fn().mockResolvedValue(undefined);
  let owner: string | null = "alice";
  return {
    bridge,
    save,
    setOwner: (next: string | null) => {
      owner = next;
    },
    sync: heardSync(bridge, () => owner, save),
  };
}
it(
  "copies the immutable event before acknowledgement and reuses it after " +
    "lost ack",
  async () => {
    const s = setup();
    s.bridge.acknowledgeHeard.mockRejectedValueOnce(Error("lost ack"));
    await expect(s.sync()).rejects.toThrow();
    await s.sync();
    const { owner, ...payload } = row;
    expect(s.save).toHaveBeenNthCalledWith(1, payload);
    expect(s.save).toHaveBeenNthCalledWith(2, payload);
    expect(s.bridge.acknowledgeHeard).toHaveBeenLastCalledWith({
      owner,
      ids: [row.eventId],
    });
  },
);
it("never acknowledges failed durable writes", async () => {
  const s = setup();
  s.save.mockRejectedValue(Error("quota"));
  await expect(s.sync()).rejects.toThrow();
  expect(s.bridge.acknowledgeHeard).not.toHaveBeenCalled();
});
it("ignores other-account records and aborts late responses", async () => {
  const s = setup();
  s.bridge.heardEvents.mockResolvedValue({
    events: [{ ...row, owner: "bob" }],
  });
  await s.sync();
  expect(s.save).not.toHaveBeenCalled();
  s.bridge.heardEvents.mockImplementation(async () => {
    s.setOwner(null);
    return { events: [row] };
  });
  await s.sync();
  expect(s.save).not.toHaveBeenCalled();
  expect(s.bridge.acknowledgeHeard).not.toHaveBeenCalled();
});
it(
  "serializes drains and disarms " + "acknowledgement after an account switch",
  async () => {
    const s = setup();
    s.save.mockImplementation(async () => s.setOwner("bob"));
    await Promise.all([s.sync(), s.sync()]);
    expect(s.save).toHaveBeenCalledOnce();
    expect(s.bridge.acknowledgeHeard).not.toHaveBeenCalled();
  },
);
