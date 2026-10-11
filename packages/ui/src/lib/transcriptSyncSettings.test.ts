import { afterEach, expect, it, vi } from "vitest";
import {
  getTranscriptSync,
  loadTranscriptSync,
  resetTranscriptSync,
  updateTranscriptSync,
} from "./transcriptSyncSettings";

afterEach(resetTranscriptSync);

it("is fail-closed when the setting is absent or cannot be loaded", async () => {
  const absent = { getSettings: vi.fn(async () => ({ settings: {} })) };
  await loadTranscriptSync(absent as never);
  expect(getTranscriptSync().enabled).toBe(false);
  const offline = { getSettings: vi.fn(async () => { throw Error("offline"); }) };
  await loadTranscriptSync(offline as never);
  expect(getTranscriptSync().enabled).toBe(false);
});

it("enables only from an explicit cloud setting and adopts the winning write", async () => {
  const api = {
    getSettings: vi.fn(async () => ({ settings: { transcriptSync: { value: { enabled: true } } } })),
    putSetting: vi.fn(async () => ({ value: { enabled: false } })),
  };
  await loadTranscriptSync(api as never);
  expect(getTranscriptSync().enabled).toBe(true);
  expect((await updateTranscriptSync(api as never, false)).enabled).toBe(false);
});

it("does not apply an old account opt-in after reset", async () => {
  let finish!: (value: unknown) => void;
  const api = { getSettings: () => new Promise(r => { finish = r; }) };
  const pending = loadTranscriptSync(api as never);
  resetTranscriptSync();
  finish({ settings: { transcriptSync: { value: { enabled: true } } } });
  await pending;
  expect(getTranscriptSync().enabled).toBe(false);
});
it("does not apply an old account opt-in save after reset", async () => {
  let finish!: (value: unknown) => void;
  const api = { putSetting: () => new Promise(r => { finish = r; }) };
  const pending = updateTranscriptSync(api as never, true);
  resetTranscriptSync();
  finish({ value: { enabled: true } });
  await expect(pending).rejects.toThrow("Account changed");
  expect(getTranscriptSync().enabled).toBe(false);
});
