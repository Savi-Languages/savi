// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { api, daemonApi, queue, positions } from "./instances";
afterEach(() => {
  api.setToken("");
  positions.setUser(null);
  vi.restoreAllMocks();
  localStorage.clear();
});
it(
  "uses the same real account identity for queue recovery, drain, and " +
    "positions",
  async () => {
    api.setToken("dev:integration-alice");
    positions.setUser("integration-alice");
    localStorage.setItem("savi.pos:integration-episode", "65000");
    expect(
      positions.recoverLegacy("integration-episode", "integration-alice"),
    ).toBe(65000);
    expect(positions.loadLocal("integration-episode")?.positionMs).toBe(65000);
    await queue.enqueue("markKnown", { lang: "ja", lemma: "猫" } as never, {
      id: "integration-action",
    });
    const post = vi.spyOn(api, "markKnown").mockResolvedValue({} as never);
    api.setToken("dev:integration-bob");
    positions.setUser("integration-bob");
    await queue.drain(api, daemonApi);
    expect(post).not.toHaveBeenCalled();
    expect(positions.loadLocal("integration-episode")).toBeNull();
    api.setToken("dev:integration-alice");
    positions.setUser("integration-alice");
    expect(await queue.recoverLegacy("integration-alice")).toBe(0);
    expect((await queue.drain(api, daemonApi)).posted).toBe(1);
    expect(post).toHaveBeenCalledTimes(1);
  },
);
