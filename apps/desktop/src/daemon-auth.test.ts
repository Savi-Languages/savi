import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "@savi/ui";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  fetch: vi.fn(),
  setAccountToken: vi.fn(),
  setToken: vi.fn(),
}));
vi.mock("@savi/ui", () => ({ daemonApi: mocks }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/plugin-http", () => ({ fetch: mocks.fetch }));

const session = (id: string) => ({ user: { id }, access_token: id }) as Session;
const ok = { ok: true, json: async () => ({ keys: [] }) };

afterEach(() => {
  expect(mocks.setToken).not.toHaveBeenCalled();
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

async function setup() {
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
  await vi.waitFor(() =>
    expect(mocks.setAccountToken).toHaveBeenLastCalledWith("second"),
  );
  finish({ ok: flag });
  await new Promise((done) => setTimeout(done, 0));
  expect(mocks.setAccountToken).toHaveBeenLastCalledWith("second");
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
  stop();
});
