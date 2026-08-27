import { describe, expect, it, vi } from "vitest";
import { refreshStaleSession, type SessionRefresher } from "./shellSync";
import type { Session } from "@savi/ui";

// The drain's own contract (order, verbatim body, ack discipline) is tested in
// Rust now, next to the loop it moved into: src-tauri/src/cloud_sync.rs. What
// remains testable here is the webview's one job — answering the shell's
// stale-token event with a refreshed session, or declining to.

const session = { access_token: "fresh", expires_at: 1_755_000_000 } as unknown as Session;

function client(over: Partial<{ session: Session | null; error: unknown }>): SessionRefresher {
  return {
    auth: {
      refreshSession: async () => ({
        data: { session: over.session ?? null },
        error: over.error ?? null,
      }),
    },
  };
}

describe("refreshStaleSession", () => {
  it("hands a refreshed session to the shell", async () => {
    const push = vi.fn(async () => {});
    const delivered = await refreshStaleSession(client({ session }), push);
    expect(delivered).toBe(true);
    expect(push).toHaveBeenCalledWith(session);
  });

  it("delivers nothing when the refresh fails (offline) — the shell asks again next tick", async () => {
    const push = vi.fn(async () => {});
    const delivered = await refreshStaleSession(client({ error: new Error("offline") }), push);
    expect(delivered).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });

  it("delivers nothing when the refresh returns no session (signed out mid-flight)", async () => {
    const push = vi.fn(async () => {});
    const delivered = await refreshStaleSession(client({ session: null }), push);
    expect(delivered).toBe(false);
    expect(push).not.toHaveBeenCalled();
  });
});
