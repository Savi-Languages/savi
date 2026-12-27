import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "@savi/ui";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  fetch: vi.fn(),
  drainSoon: vi.fn(),
  setAccountToken: vi.fn(),
  setToken: vi.fn(),
  setMediaToken: vi.fn(),
  setBaseUrl: vi.fn(),
  waitForPlaybackWrites: vi.fn(),
}));
vi.mock("@savi/ui", () => ({ daemonApi: mocks, drainSoon: mocks.drainSoon }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.fetch }));

const session = (id: string) => ({ user: { id }, access_token: id }) as Session;
const ok = { ok: true, json: async () => ({ keys: [] }) };

afterEach(() => {
  vi.useRealTimers();
  for (const [token] of mocks.setToken.mock.calls) {
    expect(["lan", "rotated-lan"]).toContain(token);
  }
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function setup() {
  vi.stubGlobal("window", new EventTarget());
  vi.stubEnv("VITE_SUPABASE_URL", "https://synthetic.invalid");
  mocks.invoke.mockResolvedValue({ url: "http://stub.invalid", token: "lan" });
  mocks.fetch.mockResolvedValue(ok);
  return (await import("./daemon-auth")).provisionDaemonTrust;
}

it.each([true, false])("ignores stale trust response ok=%s", async (flag) => {
  const start = await setup();
  let finish!: (response: unknown) => void;
  mocks.fetch
    .mockResolvedValueOnce(ok)
    .mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  const stop = start(session("first"));
  await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
  stop();
  const signOut = start(session("second"));
  // The second JWKS lookup can run, but its trust write must run last.
  await vi.waitFor(() =>
    expect(mocks.fetch.mock.calls.length).toBeGreaterThanOrEqual(3),
  );
  const callsBeforeFinish = mocks.fetch.mock.calls.length;
  finish({ ok: flag });
  await vi.waitFor(() =>
    expect(mocks.setAccountToken).toHaveBeenLastCalledWith("second"),
  );
  expect(callsBeforeFinish).toBe(3);
  expect(mocks.fetch).toHaveBeenCalledTimes(4);
  expect(mocks.setAccountToken).not.toHaveBeenCalledWith("first");
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("second");
  expect(mocks.drainSoon).toHaveBeenCalledTimes(1);
  signOut();
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("");
});

it("clears the header before a failed server lookup", async () => {
  const start = await setup();
  mocks.invoke.mockRejectedValueOnce(Error("missing daemon"));
  const stop = start(session("next"));
  expect(mocks.setAccountToken).toHaveBeenCalledWith("");
  await Promise.resolve();
  expect(mocks.fetch).not.toHaveBeenCalled();
  expect(mocks.drainSoon).not.toHaveBeenCalled();
  stop();
});

it("retries on reconnect only while signed in", async () => {
  const start = await setup();
  mocks.invoke.mockRejectedValueOnce(Error("offline"));
  const stop = start(session("first"));
  await new Promise((resume) => setTimeout(resume, 0));
  expect(mocks.drainSoon).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("online"));
  await vi.waitFor(() => expect(mocks.drainSoon).toHaveBeenCalledTimes(1));
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("first");
  stop();
  window.dispatchEvent(new Event("online"));
  expect(mocks.invoke).toHaveBeenCalledTimes(2);
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("");
});

it("restores a recovered endpoint before retrying trust", async () => {
  vi.useFakeTimers();
  const start = await setup();
  mocks.invoke.mockRejectedValueOnce(Error("offline"));
  mocks.invoke.mockResolvedValue({
    url: "http://new.invalid",
    token: "rotated-lan",
  });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const stop = start(session("alice"));
  await vi.advanceTimersByTimeAsync(0);
  mocks.fetch.mockRejectedValueOnce(Error("JWKS offline"));
  window.dispatchEvent(new Event("online"));
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.setBaseUrl).toHaveBeenLastCalledWith("http://new.invalid");
  expect(mocks.setToken).toHaveBeenLastCalledWith("rotated-lan");
  expect(mocks.setMediaToken).toHaveBeenLastCalledWith("rotated-lan");
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("");
  expect(mocks.drainSoon).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(10000);
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("alice");
  expect(mocks.drainSoon).toHaveBeenCalledTimes(1);
  expect(mocks.invoke).toHaveBeenCalledTimes(3);
  stop();
});

it("cancels delayed retries after sign-out", async () => {
  vi.useFakeTimers();
  const start = await setup();
  mocks.invoke.mockRejectedValueOnce(Error("offline"));
  const stop = start(session("alice"));
  await vi.advanceTimersByTimeAsync(0);
  stop();
  await vi.advanceTimersByTimeAsync(120000);
  expect(mocks.invoke).toHaveBeenCalledTimes(1);
  expect(mocks.drainSoon).not.toHaveBeenCalled();
});

it("waits for playback writes and skips stale trust changes", async () => {
  const start = await setup();
  let settle!: () => void;
  mocks.waitForPlaybackWrites.mockReturnValueOnce(
    new Promise<void>((resolve) => (settle = resolve)),
  );
  const stop = start(session("bob"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  const calls = mocks.fetch.mock.calls.length;
  stop();
  settle();
  const cleanup = start(session("carol"));
  await vi.waitFor(() => expect(mocks.drainSoon).toHaveBeenCalledTimes(1));
  expect(calls).toBe(1);
  expect(mocks.fetch).toHaveBeenCalledTimes(3);
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("carol");
  cleanup();
});

it("waits for native outbox session verification", async () => {
  const start = await setup();
  const verifyShell = vi.fn().mockResolvedValue(false);
  const stop = start(session("alice"), verifyShell);
  try {
    await vi.waitFor(() => expect(verifyShell).toHaveBeenCalledTimes(2));
    expect(mocks.setAccountToken).toHaveBeenLastCalledWith("");
    expect(mocks.drainSoon).not.toHaveBeenCalled();

    verifyShell.mockResolvedValue(true);
    window.dispatchEvent(new Event("online"));
    await vi.waitFor(() => expect(mocks.drainSoon).toHaveBeenCalledTimes(1));
    expect(mocks.setAccountToken).toHaveBeenLastCalledWith("alice");
  } finally {
    stop();
  }
});
