// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  KEY,
  flush,
  setVisibility,
  mount,
  heard,
  local,
  play,
} from "./playerTestFixture";
import { positions } from "../../lib/instances";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StoredPosition } from "../../lib/playbackPosition";

installPlayerFixture();

describe("PlayerView cloud resume", () => {
  it(
    "a slow first open: a late answer still moves the playhead after a " +
      "quick Play, " +
      "and the 0:00 never reaches the cloud",
    async () => {
      // Second device, nothing local, cloud read slow (cold start). The
      // listener taps Play at 0:00 before the answer arrives.
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(2);
      release();
      await flush();
      expect(media.m.currentTime).toBe(600); // followed the other device
      expect(playerMocks.state.puts.every((p) => p.positionMs !== 0)).toBe(
        true,
      );
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
    },
  );

  it(
    "slow first open: Play 5 s, Pause, late 10:00 answer, " +
      "reopen — 10:00 survives everywhere",
    async () => {
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const first = await mount();
      first.media.metadata();
      play();
      first.media.at(3);
      // 5 s in: past the 3 s near-zero rule, inside the 10 s window
      first.media.at(5);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // Nothing reached the cloud while the answer was undecided.
      expect(playerMocks.state.puts).toEqual([]);
      release();
      await flush();
      expect(first.media.m.currentTime).toBe(600); // followed
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
      first.unmount();
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
      // Reopen: the stored row matches what the screen showed.
      expect(local()?.positionMs).toBe(600_000);
      const second = await mount();
      second.media.metadata();
      await flush();
      expect(second.media.m.currentTime).toBe(600);
    },
  );

  it(
    "slow first open with the screen locked: the " +
      "keepalive flush can't beat the GET with 0:05",
    async () => {
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(3);
      media.at(5);
      // lock screen → keepalive flush while the read is pending
      setVisibility("hidden");
      document.dispatchEvent(new Event("freeze"));
      await flush();
      expect(playerMocks.state.puts).toEqual([]);
      release();
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
      expect(media.m.currentTime).toBe(600);
    },
  );

  it(
    "when the late answer is NOT followed, " +
      "what was held back is sent once it's decided",
    async () => {
      // This device's local copy is newer than the cloud's: nothing to follow.
      playerMocks.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 100_000,
          durationMs: null,
          updatedAtMs: Date.now() - 1_000,
        }),
      );
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const { media } = await mount();
      media.metadata();
      play();
      media.at(101);
      media.at(105);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      expect(playerMocks.state.puts).toEqual([]); // undecided: held back
      release();
      await flush();
      expect(media.m.currentTime).toBe(105); // not followed
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(105_000); // and now sent
    },
  );

  it(
    "a late cloud answer never moves the playhead after a seek, " +
      "or after real listening",
    async () => {
      for (const how of ["seek", "listened"] as const) {
        cleanup();
        playerMocks.state.storage.setItem(
          "savi.pos:cap-1",
          JSON.stringify({
            positionMs: 100_000,
            durationMs: null,
            updatedAtMs: 1,
          }),
        );
        let release!: () => void;
        playerMocks.state.gate = new Promise((r) => (release = r));
        playerMocks.state.cloud.set(KEY, {
          positionMs: 1_000_000,
          durationMs: null,
          updatedAtMs: 2,
        });
        const { media } = await mount();
        media.metadata();
        expect(media.m.currentTime).toBe(100); // local copy, at once
        if (how === "seek")
          fireEvent.change(screen.getByLabelText("Seek"), {
            target: { value: "200000" },
          });
        else {
          play();
          media.at(115); // listened on past the 10 s window
        }
        const at = media.m.currentTime;
        release();
        await flush();
        expect(media.m.currentTime, how).toBe(at);
      }
    },
  );

  it("following the other device logs NOTHING as heard here", async () => {
    // Pause at 1:00, the phone sits in a pocket for 30 minutes while the
    // desktop listens on to 9:00, then the phone comes back.
    const { media } = await mount();
    media.metadata();
    play();
    media.at(60);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    await flush();
    const before = heard();
    vi.setSystemTime(Date.now() + 30 * 60_000);
    playerMocks.state.cloud.set(KEY, {
      positionMs: 540_000,
      durationMs: null,
      updatedAtMs: Date.now(),
    });
    setVisibility("hidden");
    setVisibility("visible");
    await flush();
    expect(media.m.currentTime).toBe(540);
    expect(heard()).toBe(before); // was ~48 lines before the re-anchor fix
  });

  it(
    "does not follow a cloud position " + "OLDER than this device's pause",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(900);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      playerMocks.state.cloud.set(KEY, {
        positionMs: 300_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      setVisibility("hidden");
      setVisibility("visible");
      await flush();
      expect(media.m.currentTime).toBe(900);
    },
  );

  it(
    "a provisional save from an undecided mount " +
      "doesn't outrank the cloud after reopen",
    async () => {
      // Slow first read; Play 3 s then 5 s; leave before the answer lands.
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const first = await mount();
      first.media.metadata();
      play();
      first.media.at(3);
      first.media.at(5);
      first.unmount();
      await flush();
      release();
      await flush();
      expect(playerMocks.state.puts).toEqual([]);
      // Reopen with a fast cloud: the other device's 10:00 still wins — the
      // 0:05 was never a decision, only a quick Play during the read.
      playerMocks.state.gate = null;
      const second = await mount();
      second.media.metadata();
      await flush();
      expect(second.media.m.currentTime).toBe(600);
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
    },
  );

  it(
    "a quick Play while a refresh read is " +
      "pending can't overwrite the newer position",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(900);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // The other device moved on to 16:40; this tab comes back and asks again,
      // but the answer is slow.
      playerMocks.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: Date.now() + 1_000,
      });
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      setVisibility("hidden");
      setVisibility("visible");
      play();
      media.at(901);
      vi.setSystemTime(Date.now() + 6_000);
      media.at(906);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      release();
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(1_000_000);
      // followed: six seconds is not a choice
      expect(media.m.currentTime).toBe(1_000);
    },
  );

  it(
    "an auto-advanced episode starts at 0, " + "whatever the cloud says late",
    async () => {
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: 2,
      });
      const { media } = await mount({ autoPlay: true });
      media.metadata();
      release();
      await flush();
      expect(media.m.currentTime).toBe(0);
    },
  );

  it(
    "a late cloud answer before any " + "interaction moves the playhead once",
    async () => {
      playerMocks.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 100_000,
          durationMs: null,
          updatedAtMs: 1,
        }),
      );
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: 2,
      });
      const { media } = await mount();
      media.metadata();
      // Our write is held until the read settles — nothing raced it.
      expect(playerMocks.state.puts).toEqual([]);
      release();
      await flush();
      expect(media.m.currentTime).toBe(1000);
      // A later metadata (a recovery reload) does not apply it again.
      media.m.currentTime = 990;
      media.metadata();
      expect(media.m.currentTime).toBe(990);
    },
  );

  it(
    "a failed cloud read is not a decision: reopening never " +
      "pushes the provisional 0:05 over the cloud's 10:00",
    async () => {
      // Leave a provisional 0:05 behind: slow first read, Play, leave.
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 60_000,
      });
      const first = await mount();
      first.media.metadata();
      play();
      first.media.at(3);
      first.media.at(5);
      first.unmount();
      await flush();
      release();
      await flush();
      expect(local()?.provisional).toBeTruthy();
      // Reopen with GET failing while PUT works.
      playerMocks.state.gate = null;
      playerMocks.state.getFails = true;
      // Timers too now (beforeEach fakes only Date), to drive the retry.
      const t = Date.now();
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(t);
      const second = await mount();
      second.media.metadata();
      await flush();
      expect(playerMocks.state.puts).toEqual([]); // was a 5,000 ms PUT
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
      expect(local()?.provisional).toBeTruthy(); // still undecided
      // Asked again; once the cloud answers, the decision is the real one.
      playerMocks.state.getFails = false;
      await act(() => vi.advanceTimersByTimeAsync(3_000));
      await flush();
      expect(second.media.m.currentTime).toBe(600);
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
    },
  );

  it(
    "another account's local row on this device neither " +
      "resumes here nor reaches this account's cloud",
    async () => {
      // Account A listened to 10:00 on this shared device.
      positions.setUser("user-a");
      const a = await mount();
      a.media.metadata();
      await flush();
      play();
      a.media.at(600);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      a.unmount();
      await flush();
      // B signs in; B's cloud has 2:00 for the same capture.
      positions.setUser("user-b");
      playerMocks.state.cloud.clear();
      playerMocks.state.puts.length = 0;
      playerMocks.state.cloud.set(KEY, {
        positionMs: 120_000,
        durationMs: null,
        updatedAtMs: Date.now() - 3_600_000,
      });
      const b = await mount();
      b.media.metadata();
      await flush();
      expect(b.media.m.currentTime).toBe(120); // was 600
      play();
      b.media.at(121);
      vi.setSystemTime(Date.now() + 6_000);
      b.media.at(125);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // was 605,000
      expect(playerMocks.state.puts.every((p) => p.positionMs < 600_000)).toBe(
        true,
      );
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(125_000);
    },
  );
});
