// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  getTranscriptSync,
  loadTranscriptSync,
  resetTranscriptSync,
  updateTranscriptSync,
} from "./transcriptSyncSettings";

afterEach(resetTranscriptSync);

it("restores an offline opt-out in a fresh client", async () => {
  const api = {
    baseUrl: "https://sync.test",
    token: "dev:cold-reader",
    putSetting: vi.fn().mockRejectedValue(Error("offline")),
    getSettings: vi.fn().mockResolvedValue({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
  };
  await expect(updateTranscriptSync(api as never, false)).rejects.toThrow();
  resetTranscriptSync();
  vi.resetModules();
  const fresh = await import("./transcriptSyncSettings");
  try {
    await fresh.loadTranscriptSync(api as never);
    expect(fresh.getTranscriptSync()).toEqual({
      enabled: false,
      pendingOptOut: true,
    });
    expect(api.getSettings).not.toHaveBeenCalled();
    api.putSetting.mockResolvedValue({ value: { enabled: false } });
    await fresh.loadTranscriptSync(api as never);
    expect(fresh.getTranscriptSync()).toEqual({ enabled: false });
    expect(api.putSetting.mock.calls[0]).toEqual(api.putSetting.mock.calls[2]);
  } finally {
    fresh.resetTranscriptSync();
  }
});

it("stops sync immediately and retains an offline opt-out", async () => {
  const api = {
    baseUrl: "https://sync.test",
    token: "dev:offline-choice",
    getSettings: async () => ({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
    putSetting: vi.fn().mockRejectedValue(new Error("offline")),
  };
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(true);
  const off = updateTranscriptSync(api as never, false);
  const whileSaving = getTranscriptSync().enabled;
  await expect(off).rejects.toThrow("offline");
  expect(whileSaving).toBe(false);
  expect(getTranscriptSync().enabled).toBe(false);
  resetTranscriptSync();
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(false);
  api.token = "dev:other-reader";
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(true);
  api.token = "dev:offline-choice";
  api.putSetting.mockResolvedValue({ value: { enabled: false } });
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(false);
  expect(api.putSetting.mock.calls.at(-1)?.slice(0, 2)).toEqual([
    "transcriptSync",
    { enabled: false },
  ]);
});

it("an old opt-in reply cannot undo a later local opt-out", async () => {
  let finish!: (res: unknown) => void;
  const api = {
    baseUrl: "https://sync.test",
    token: "dev:ordering",
    putSetting: vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            finish = r;
          }),
      )
      .mockResolvedValueOnce({ value: { enabled: false } }),
  };
  const first = updateTranscriptSync(api as never, true);
  await updateTranscriptSync(api as never, false);
  finish({ value: { enabled: true } });
  await first;
  expect(getTranscriptSync().enabled).toBe(false);
});

it(
  "is fail-closed when the setting " + "is absent or cannot be loaded",
  async () => {
    const absent = { getSettings: vi.fn(async () => ({ settings: {} })) };
    await loadTranscriptSync(absent as never);
    expect(getTranscriptSync().enabled).toBe(false);
    const offline = {
      getSettings: vi.fn(async () => {
        throw Error("offline");
      }),
    };
    await loadTranscriptSync(offline as never);
    expect(getTranscriptSync().enabled).toBe(false);
  },
);

it(
  "enables only from an explicit cloud " +
    "setting and adopts the winning write",
  async () => {
    const api = {
      getSettings: vi.fn(async () => ({
        settings: { transcriptSync: { value: { enabled: true } } },
      })),
      putSetting: vi.fn(async () => ({ value: { enabled: false } })),
    };
    await loadTranscriptSync(api as never);
    expect(getTranscriptSync().enabled).toBe(true);
    expect((await updateTranscriptSync(api as never, false)).enabled).toBe(
      false,
    );
  },
);

it("does not apply an old account opt-in after reset", async () => {
  let finish!: (value: unknown) => void;
  const api = {
    getSettings: () =>
      new Promise((r) => {
        finish = r;
      }),
  };
  const pending = loadTranscriptSync(api as never);
  resetTranscriptSync();
  finish({ settings: { transcriptSync: { value: { enabled: true } } } });
  await pending;
  expect(getTranscriptSync().enabled).toBe(false);
});
it("does not apply an old account opt-in save after reset", async () => {
  let finish!: (value: unknown) => void;
  const api = {
    putSetting: () =>
      new Promise((r) => {
        finish = r;
      }),
  };
  const pending = updateTranscriptSync(api as never, true);
  resetTranscriptSync();
  finish({ value: { enabled: true } });
  await expect(pending).rejects.toThrow("Account changed");
  expect(getTranscriptSync().enabled).toBe(false);
});

it(
  "does not expose a previous account's opt-in before the host resets " +
    "settings",
  async () => {
    const api = {
      baseUrl: "https://api.test",
      token: "dev:alice",
      getSettings: async () => ({
        settings: { transcriptSync: { value: { enabled: true } } },
      }),
    };
    await loadTranscriptSync(api as never);
    expect(getTranscriptSync().enabled).toBe(true);
    api.token = "dev:bob";
    expect(getTranscriptSync().enabled).toBe(false);
  },
);
it(
  "ignores an in-flight opt-in if the account changes without an explicit " +
    "reset",
  async () => {
    let finish!: (v: unknown) => void;
    const api = {
      baseUrl: "https://api.test",
      token: "dev:alice",
      getSettings: () =>
        new Promise((r) => {
          finish = r;
        }),
    };
    const pending = loadTranscriptSync(api as never);
    api.token = "dev:bob";
    finish({ settings: { transcriptSync: { value: { enabled: true } } } });
    await pending;
    expect(getTranscriptSync().enabled).toBe(false);
  },
);

it("an offline settings snapshot cannot grant upload permission", async () => {
  const api = {
    getSettings: async () => ({
      offline: true,
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
  };
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(false);
});

it("suspends uploads while a disable is pending and if it fails", async () => {
  const api = {
    getSettings: async () => ({
      settings: { transcriptSync: { value: { enabled: true } } },
    }),
    putSetting: async () => {
      throw Error("offline");
    },
  };
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(true);
  const pending = updateTranscriptSync(api as never, false);
  const enabled = getTranscriptSync().enabled;
  await expect(pending).rejects.toThrow("offline");
  expect(enabled).toBe(false);
  expect(getTranscriptSync().enabled).toBe(false);
});
