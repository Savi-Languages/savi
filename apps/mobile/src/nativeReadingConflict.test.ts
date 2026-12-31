import { afterEach, expect, it, vi } from "vitest";
import { api } from "@ui/lib/instances";
import { ReadingRepository } from "@ui/lib/readingRepository";
import { Cache, doc } from "@ui/lib/readingRepository.testFixtures";
import type { SettingRow } from "@ui/lib/types";
import { cachedNativeFetch } from "./nativeFetch";

const preferences = vi.hoisted(() => new Map<string, string>());
vi.mock("@capacitor/preferences", () => ({
  Preferences: {
    get: async ({ key }: { key: string }) => ({
      value: preferences.get(key) ?? null,
    }),
    set: async ({ key, value }: { key: string; value: string }) => {
      preferences.set(key, value);
    },
    remove: async ({ key }: { key: string }) => preferences.delete(key),
    keys: async () => ({ keys: [...preferences.keys()] }),
  },
}));

const original = { base: api.baseUrl, token: api.token };
afterEach(() => {
  vi.restoreAllMocks();
  api.setFetchFn(fetch);
  api.setToken(original.token ?? "");
  api.setBaseUrl(original.base);
  preferences.clear();
});

const capture = { ...doc, origin: "device-capture" as const };

// Let a GET fail while a subsequent PUT could succeed. The phone can still
// read cached settings, but they may predate a move on the other device.
async function readers() {
  const state = { offlineRead: false, loseConfirmation: false, writes: 0 };
  const rows: Record<string, SettingRow> = {};
  let delay: Promise<void> | undefined;
  let captured: (() => void) | undefined;
  const server: typeof fetch = async (input, init) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && path === "/v2/settings") {
      if (state.offlineRead) throw Error("Offline");
      const snapshot = Response.json({ settings: rows });
      captured?.();
      if (delay) await delay;
      return snapshot;
    }
    if (req.method !== "PUT" || !path.startsWith("/v2/settings/rd1_"))
      throw Error("Unexpected request");
    const key = path.split("/").at(-1)!;
    const { value, updatedAtMs } = await req.json();
    rows[key] = { value, updatedAtMs, version: (rows[key]?.version ?? 0) + 1 };
    state.writes++;
    if (state.loseConfirmation) state.offlineRead = true;
    return Response.json(rows[key]);
  };
  const phoneFetch = cachedNativeFetch(server);
  api.setBaseUrl("https://sv81.example.test");
  api.setToken("dev:private-reader");
  api.setFetchFn(phoneFetch);
  const phone = new ReadingRepository(undefined, new Cache());
  const peer = new ReadingRepository(undefined, new Cache());
  await phone.add(capture);
  await peer.add(capture);
  await phone.open(doc.id);
  await peer.open(doc.id);
  await phone.save(doc.id, (p) => ({ ...p, sentence: 1, audioMs: 1200 }), true);
  async function movePeer(audioMs: number) {
    // The peer has no access to the phone's Preferences.
    api.setFetchFn(server);
    try {
      await peer.save(doc.id, (p) => ({ ...p, audioMs }));
    } finally {
      api.setFetchFn(phoneFetch);
    }
  }
  await movePeer(4200);
  async function holdEarlierRead() {
    let release!: () => void;
    const snapshot = new Promise<void>((resolve) => {
      captured = resolve;
    });
    delay = new Promise<void>((resolve) => {
      release = resolve;
    });
    const prior = api.getSettings("background", { fresh: true });
    await snapshot;
    captured = undefined;
    // A second device changes its existing row after the older snapshot
    // was taken. It does not invalidate requests on this device.
    const row = Object.values(rows)[0];
    const position = JSON.parse(String(row.value));
    position[0] = ++row.updatedAtMs;
    position[2] = 6300;
    row.value = JSON.stringify(position);
    row.version++;
    return async () => {
      delay = undefined;
      release();
      await prior;
    };
  }
  return { phone, state, movePeer, holdEarlierRead };
}

it("keeps an offline move queued until a live conflict check", async () => {
  const { phone, state } = await readers();
  const before = state.writes;
  state.offlineRead = true;
  const queued = await phone.sync(doc.id, "progress-only");
  expect(state.writes).toBe(before);
  expect(queued.roaming?.dirty).toContain(-1);
  expect((await phone.open(doc.id)).record.progress.audioMs).toBe(1200);
  state.offlineRead = false;
  await expect(phone.sync(doc.id, "progress-only")).rejects.toThrow(
    /another device/,
  );
});

it("rejects a cached comparison after a newer remote move", async () => {
  const { phone, state, movePeer } = await readers();
  const { local, remote } = await phone.comparePlaces(capture);
  expect(remote.progress.audioMs).toBe(4200);
  await movePeer(5500);
  const before = state.writes;
  state.offlineRead = true;
  await expect(phone.resolvePlace(local, remote, "cloud")).rejects.toThrow(
    /Reconnect/,
  );
  expect(state.writes).toBe(before);
  await expect(phone.comparePlaces(capture)).rejects.toThrow(/Reconnect/);
  state.offlineRead = false;
  const fresh = await phone.comparePlaces(capture);
  expect(fresh.local.progress.audioMs).toBe(1200);
  expect(fresh.remote.progress.audioMs).toBe(5500);
  const selected = await phone.resolvePlace(fresh.local, fresh.remote, "cloud");
  expect(selected.progress.audioMs).toBe(5500);
  expect(state.writes).toBe(before + 1);
});

it("checks again after an older settings read finishes", async () => {
  const { phone, state, holdEarlierRead } = await readers();
  const { local, remote } = await phone.comparePlaces(capture);
  const before = state.writes;
  const release = await holdEarlierRead();
  const get = vi.spyOn(api, "getSettings");
  const saving = phone.resolvePlace(local, remote, "device");
  try {
    await vi.waitFor(() => expect(get).toHaveBeenCalled());
  } finally {
    await release();
  }
  await expect(saving).rejects.toThrow(/changed/);
  expect(state.writes).toBe(before);
  const pair = await phone.comparePlaces(capture);
  expect(pair.local.progress.audioMs).toBe(1200);
  expect(pair.remote.progress.audioMs).toBe(6300);
});

it("confirms a lost reply once the phone is back online", async () => {
  const { phone, state } = await readers();
  const { local, remote } = await phone.comparePlaces(capture);
  const before = state.writes;
  state.loseConfirmation = true;
  await expect(phone.resolvePlace(local, remote, "device")).rejects.toThrow(
    /Reconnect/,
  );
  expect(state.writes).toBe(before + 1);
  const held = await phone.open(doc.id);
  expect(held.roaming?.choosing).toBeDefined();
  expect(held.roaming?.dirty).toContain(-1);
  state.offlineRead = false;
  state.loseConfirmation = false;
  const retried = await phone.resolvePlace(local, remote, "device");
  expect(retried.progress.audioMs).toBe(1200);
  expect(state.writes).toBe(before + 1);
});
