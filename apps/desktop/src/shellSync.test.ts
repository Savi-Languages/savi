import { describe, expect, it, vi } from "vitest";
import {
  clearShellSession,
  pushSessionToShell,
  refreshStaleSession,
  staleTokenHandler,
  watchForStaleToken,
  type SessionRefresher,
} from "./shellSync";
import type { Session } from "@savi/ui";

// The drain's own contract (order, verbatim body, ack discipline) is tested in
// Rust now, next to the loop it moved into: src-tauri/src/cloud_sync.rs. What
// remains testable here is the webview's one job — answering the shell's
// stale-token event with a refreshed session, or declining to.

const listen = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/event", () => ({ listen }));
const ipc = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke: ipc }));
vi.mock("@savi/ui", () => ({ api: { baseUrl: "https://cloud.invalid" } }));

const session = {
  user: { id: "a" },
  access_token: "fresh",
  expires_at: 1_755_000_000,
} as unknown as Session;

function client(
  over: Partial<{ session: Session | null; error: unknown }>,
): SessionRefresher {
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

  it(
    "delivers nothing when the refresh fails (offline) — the shell asks " +
      "again next tick",
    async () => {
      const push = vi.fn(async () => {});
      const delivered = await refreshStaleSession(
        client({ error: new Error("offline") }),
        push,
      );
      expect(delivered).toBe(false);
      expect(push).not.toHaveBeenCalled();
    },
  );

  it(
    "delivers nothing when the refresh returns no session (signed out " +
      "mid-flight)",
    async () => {
      const push = vi.fn(async () => {});
      const delivered = await refreshStaleSession(
        client({ session: null }),
        push,
      );
      expect(delivered).toBe(false);
      expect(push).not.toHaveBeenCalled();
    },
  );
});

describe("staleTokenHandler", () => {
  it(
    "coalesces repeated stale events " + "while a refresh is in flight",
    async () => {
      let finish!: (value: {
        data: { session: Session | null };
        error: unknown;
      }) => void;
      const refreshSession = vi.fn(
        () =>
          new Promise<{ data: { session: Session | null }; error: unknown }>(
            (resolve) => {
              finish = resolve;
            },
          ),
      );
      const push = vi.fn(async () => {});
      const handle = staleTokenHandler({ auth: { refreshSession } }, push);

      handle();
      handle();
      expect(refreshSession).toHaveBeenCalledTimes(1);

      finish({ data: { session }, error: null });
      await vi.waitFor(() => expect(push).toHaveBeenCalledWith(session));
      handle();
      expect(refreshSession).toHaveBeenCalledTimes(2);
    },
  );
});

it("does not restore an old refresh after shell sign-out", async () => {
  const push = vi.fn(async () => {});
  const pending = refreshStaleSession(client({ session }), push);
  await clearShellSession();
  expect(await pending).toBe(false);
  expect(push).not.toHaveBeenCalled();
});

it("keeps the latest token and subject together across IPC", async () => {
  ipc.mockReset();
  let release!: () => void;
  ipc.mockImplementationOnce(
    () => new Promise<boolean>((resolve) => (release = () => resolve(true))),
  );
  ipc.mockResolvedValue(true);
  const old = pushSessionToShell(session);
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledOnce());
  const next = pushSessionToShell({
    ...session,
    access_token: "token-b",
    user: { ...session.user, id: "b" },
  });
  release();
  expect(await old).toBe(false);
  expect(await next).toBe(true);
  expect(ipc).toHaveBeenLastCalledWith("sync_set_session", {
    userId: "b",
    accessToken: "token-b",
    cloudBase: "https://cloud.invalid",
    expiresAt: session.expires_at,
  });
});

it("treats rejected refreshes and handoffs as failed delivery", async () => {
  const push = vi.fn().mockRejectedValueOnce(new Error("IPC"));
  const refreshSession = vi.fn().mockRejectedValueOnce(new Error("offline"));
  const offline = { auth: { refreshSession } };
  await expect(refreshStaleSession(offline, push)).resolves.toBe(false);
  expect(push).not.toHaveBeenCalled();
  await expect(refreshStaleSession(client({ session }), push)).resolves.toBe(
    false,
  );
  push.mockResolvedValue(false);
  expect(await refreshStaleSession(client({ session }), push)).toBe(false);
});

it("retries an offline stale event and removes the listener", async () => {
  const unlisten = vi.fn();
  listen.mockResolvedValueOnce(unlisten);
  ipc.mockReset().mockResolvedValue(true);
  const refreshSession = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ data: { session }, error: null });
  const stop = watchForStaleToken({ auth: { refreshSession } });
  const [event, emit] = listen.mock.calls[0];
  expect(event).toBe("savi://cloud-token-stale");
  emit();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(ipc).not.toHaveBeenCalled();
  emit();
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledOnce());
  expect(ipc).toHaveBeenCalledWith(
    "sync_set_session",
    expect.objectContaining({ userId: "a", accessToken: "fresh" }),
  );
  stop();
  emit();
  await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
  expect(refreshSession).toHaveBeenCalledTimes(2);
});

it("discards an unfinished refresh on listener disposal", async () => {
  const refreshSession = vi.fn().mockResolvedValue({
    data: { session },
    error: null,
  });
  const push = vi.fn(async () => {});
  const handle = staleTokenHandler({ auth: { refreshSession } }, push);
  handle();
  handle.dispose();
  await new Promise((resolve) => setTimeout(resolve, 0));
  handle();
  expect(refreshSession).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
});

it("orders a sign-out before a replacement that fails", async () => {
  let release!: () => void;
  ipc
    .mockReset()
    .mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (release = () => resolve(true))),
    )
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("offline"));
  const old = pushSessionToShell(session);
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledOnce());
  const cleared = clearShellSession();
  const next = pushSessionToShell({
    ...session,
    user: { ...session.user, id: "b" },
    access_token: "token-b",
  });
  release();
  expect(await old).toBe(false);
  await cleared;
  expect(await next).toBe(false);
  expect(ipc.mock.calls.map(([command]) => command)).toEqual([
    "sync_set_session",
    "sync_clear_session",
    "sync_set_session",
  ]);
});

it("retries a rejected native clear before a new session", async () => {
  ipc
    .mockReset()
    .mockRejectedValueOnce(new Error("IPC"))
    .mockResolvedValueOnce(undefined)
    .mockResolvedValueOnce(true);
  const clear = clearShellSession();
  const push = pushSessionToShell(session);
  expect(await clear).toBe(true);
  expect(await push).toBe(true);
  expect(ipc.mock.calls.map(([command]) => command)).toEqual([
    "sync_clear_session",
    "sync_clear_session",
    "sync_set_session",
  ]);
});

it("reports a persistent clear failure without looping", async () => {
  ipc.mockReset().mockRejectedValue(new Error("IPC"));
  expect(await clearShellSession()).toBe(false);
  expect(ipc).toHaveBeenCalledTimes(2);
});

it("shares a native pause between sign-out and host cleanup", async () => {
  let finish!: () => void;
  ipc.mockReset().mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const first = clearShellSession();
  const cleanup = clearShellSession();
  expect(first).toBe(cleanup);
  await vi.waitFor(() => expect(ipc).toHaveBeenCalledOnce());
  finish();
  expect(await cleanup).toBe(true);
});

it(
  "blocks a replacement handoff " + "after both native clear attempts fail",
  async () => {
    ipc
      .mockReset()
      .mockRejectedValueOnce(new Error("offline"))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(true);
    try {
      const clearing = clearShellSession();
      const replacement = pushSessionToShell(session);
      expect(await clearing).toBe(false);
      expect(await replacement).toBe(false);
      expect(ipc.mock.calls.map(([name]) => name)).toEqual([
        "sync_clear_session",
        "sync_clear_session",
      ]);
      expect(await clearShellSession()).toBe(true);
      expect(await pushSessionToShell(session)).toBe(true);
    } finally {
      ipc.mockResolvedValue(true);
      await clearShellSession();
    }
  },
);
