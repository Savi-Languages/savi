import { afterEach, expect, it, vi } from "vitest";

const hooks = vi.hoisted(() => ({
  listen: vi.fn(),
  app: vi.fn(),
  home: vi.fn(),
  reading: vi.fn(),
}));

vi.mock("./nativeInbox", () => ({ listenForShares: hooks.listen }));
vi.mock("./qa", () => {
  hooks.home();
  return {};
});
vi.mock("./qaReading", () => {
  hooks.reading();
  return {};
});
vi.mock("./app", () => {
  hooks.app();
  return {};
});

afterEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it.each(["", "?readingQA=1&library&shows"])(
  "uses the same isolated inbox on QA launch and reading %s",
  async (search) => {
    vi.stubEnv("VITE_SAVI_MOBILE_QA", "1");
    vi.stubGlobal("location", { search });
    await import("./main");
    expect(search ? hooks.reading : hooks.home).toHaveBeenCalledOnce();
    expect(hooks.listen).toHaveBeenCalledExactlyOnceWith("dev:reading-qa");
    expect(hooks.app).not.toHaveBeenCalled();
  },
);

it("never installs a QA share owner from an ordinary app URL", async () => {
  vi.stubEnv("VITE_SAVI_MOBILE_QA", "0");
  vi.stubGlobal("location", { search: "?readingQA=1&library&shows" });
  await import("./main");
  expect(hooks.app).toHaveBeenCalledOnce();
  expect(hooks.listen).not.toHaveBeenCalled();
  expect(hooks.reading).not.toHaveBeenCalled();
});
