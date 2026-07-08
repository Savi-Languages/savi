import { describe, expect, it, vi } from "vitest";
import { drainCycle, type DrainDeps } from "./sync";

function res(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as unknown as Response;
}

function deps(over: Partial<DrainDeps> & { fetchFn: typeof fetch }): DrainDeps {
  return {
    getDaemon: async () => ({ url: "http://localhost:4670", token: "lan-tok" }),
    cloudBase: () => "https://cloud.example",
    cloudToken: () => "jwt-tok",
    ...over,
  };
}

describe("drainCycle", () => {
  it("drains the daemon, pushes to the cloud, then acks — in that order", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const batch = { encounters: [{ id: "e1" }, { id: "e2" }], actions: [{ id: "a1" }] };
    const fetchFn = vi.fn(async (url: unknown, init?: RequestInit) => {
      const u = String(url);
      calls.push({ url: u, init });
      if (u.includes("/v2/outbox?")) return res(batch);
      if (u.endsWith("/v2/events")) return res({ stored: 3, maxSeq: 3 });
      if (u.endsWith("/v2/outbox/ack")) return res({ ok: true });
      throw new Error(`unexpected ${u}`);
    }) as unknown as typeof fetch;

    const moved = await drainCycle(deps({ fetchFn }));

    expect(moved).toBe(3);
    expect(calls.map((c) => c.url)).toEqual([
      "http://localhost:4670/v2/outbox?limit=500",
      "https://cloud.example/v2/events",
      "http://localhost:4670/v2/outbox/ack",
    ]);
    // The events push carries the full batch verbatim…
    expect(JSON.parse(calls[1].init!.body as string)).toEqual(batch);
    // …with the cloud JWT, while the daemon calls use the LAN token.
    expect((calls[0].init!.headers as Record<string, string>).authorization).toBe("Bearer lan-tok");
    expect((calls[1].init!.headers as Record<string, string>).authorization).toBe("Bearer jwt-tok");
    // The ack carries only the ids.
    expect(JSON.parse(calls[2].init!.body as string)).toEqual({
      encounterIds: ["e1", "e2"],
      actionIds: ["a1"],
    });
  });

  it("no-ops on an empty outbox (no push, no ack)", async () => {
    const fetchFn = vi.fn(async () => res({ encounters: [], actions: [] })) as unknown as typeof fetch;
    const moved = await drainCycle(deps({ fetchFn }));
    expect(moved).toBe(0);
    expect(fetchFn).toHaveBeenCalledTimes(1); // only the outbox GET
  });

  it("does nothing when signed out — never touches the daemon", async () => {
    const fetchFn = vi.fn(async () => res({})) as unknown as typeof fetch;
    const getDaemon = vi.fn(async () => ({ url: "x", token: "y" }));
    const moved = await drainCycle(deps({ fetchFn, cloudToken: () => null, getDaemon }));
    expect(moved).toBe(0);
    expect(fetchFn).not.toHaveBeenCalled();
    expect(getDaemon).not.toHaveBeenCalled();
  });

  it("does NOT ack when the cloud push fails — events stay pending", async () => {
    const batch = { encounters: [{ id: "e1" }], actions: [] };
    const seen: string[] = [];
    const fetchFn = vi.fn(async (url: unknown) => {
      const u = String(url);
      seen.push(u);
      if (u.includes("/v2/outbox?")) return res(batch);
      if (u.endsWith("/v2/events")) return res({}, false, 500);
      return res({});
    }) as unknown as typeof fetch;

    await expect(drainCycle(deps({ fetchFn }))).rejects.toThrow(/push failed/);
    expect(seen.some((u) => u.endsWith("/v2/outbox/ack"))).toBe(false);
  });
});
