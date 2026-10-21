import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TodayAudioCache } from "./todayAudio";
import type { ResolvedLine } from "./encounterLine";
import { REAL_FILE_SIZE, REAL_INIT, REAL_MFRA, REAL_MFRA_OFFSET } from "./__fixtures__/realFragmentedMp4";
const mocks = vi.hoisted(() => ({ range: vi.fn(), native: false, supported: true }));
vi.mock("./audioSource", () => ({ episodeRangeFetcher: () => mocks.range }));
vi.mock("./playbackElement", () => ({ hasNativePlayback: () => mocks.native }));
vi.mock("./instances", () => ({ daemonApi: { baseUrl: "http://local" } }));
vi.mock("./clipPlayback", async original => ({ ...await original<object>(), isSupported: () => mocks.supported }));
const line = { text: "Original sentence", startMs: 60000, endMs: 63000,
  episode: { id: "Show/Episode", source: "drive", drive: { audioFileId: "file", audioRevision: "v1" } } } as ResolvedLine;
beforeEach(() => {
  mocks.native = false; mocks.supported = true;
  const bytes = new Uint8Array(REAL_FILE_SIZE); bytes.set(REAL_INIT);
  bytes.set([0,0,0,8,0x6d,0x6f,0x6f,0x66], REAL_INIT.byteLength); bytes.set(REAL_MFRA, REAL_MFRA_OFFSET);
  mocks.range.mockReset().mockImplementation(async (start, end) => ({ bytes: bytes.slice(start,end+1), totalSize: bytes.length }));
});
afterEach(() => vi.restoreAllMocks());
it("shares prewarming with a click, fetches only fragments, and reuses repeat clips", async () => {
  const cache = new TodayAudioCache("alice");
  const [warm, clicked] = await Promise.all([cache.prepare(line), cache.prepare(line)]);
  expect(warm).toBe(clicked); expect(warm?.fragments.length).toBeGreaterThan(0);
  expect(mocks.range).toHaveBeenCalledTimes(3);
  const bytes = mocks.range.mock.calls.reduce((n, [start,end]) => n + end - start + 1, 0);
  expect(bytes).toBeLessThan(200000); expect(bytes).toBeLessThan(REAL_FILE_SIZE / 10);
  await cache.prepare(line); expect(mocks.range).toHaveBeenCalledTimes(3);
  await cache.prepare({ ...line, startMs: 64000, endMs: 65000 });
  expect(mocks.range).toHaveBeenCalledTimes(4);
});
it("does not reuse audio between accounts or content revisions", async () => {
  const cache = new TodayAudioCache("alice"); await cache.prepare(line);
  await new TodayAudioCache("bob").prepare(line); expect(mocks.range).toHaveBeenCalledTimes(6);
  await cache.prepare({ ...line, episode: { ...line.episode, drive: { ...line.episode.drive!, audioRevision: "v2" } } });
  expect(mocks.range).toHaveBeenCalledTimes(9);
});
it("bounds the recent cache and retries a failed fetch", async () => {
  const cache = new TodayAudioCache("alice");
  mocks.range.mockRejectedValueOnce(Error("offline"));
  await expect(cache.prepare(line)).rejects.toThrow("offline");
  expect(await cache.prepare(line)).not.toBeNull();
  for (let i=1;i<=4;i++) await cache.prepare({ ...line, startMs: 60000+i*3000, endMs: 62000+i*3000 });
  const before = mocks.range.mock.calls.length;
  await cache.prepare(line); expect(mocks.range).toHaveBeenCalledTimes(before+1);
});
it("keeps native saved-file playback and unsupported runtimes out of range fetching", async () => {
  const cache = new TodayAudioCache("alice"); mocks.native = true;
  expect(await cache.prepare(line)).toBeNull();
  mocks.native = false; mocks.supported = false;
  expect(await cache.prepare(line)).toBeNull(); expect(mocks.range).not.toHaveBeenCalled();
});
it("keeps shared preparation alive for the next card while rejecting the departed caller", async () => {
  const original = mocks.range.getMockImplementation()!;
  let release!: () => void;
  mocks.range.mockImplementationOnce(async (...args) => { await new Promise<void>(resolve => { release = resolve; }); return original(...args); });
  const cache = new TodayAudioCache("alice"); let firstCurrent = true;
  const first = cache.prepare(line, () => firstCurrent);
  const firstRejected = expect(first).rejects.toThrow(/cancel/i);
  firstCurrent = false;
  const second = cache.prepare({ ...line, startMs: 64000, endMs: 65000 });
  release(); await firstRejected;
  expect(await second).not.toBeNull(); expect(mocks.range).toHaveBeenCalledTimes(3);
});
