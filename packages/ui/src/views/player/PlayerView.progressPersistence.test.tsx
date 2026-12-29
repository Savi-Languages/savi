// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  KEY,
  flush,
  setVisibility,
  mount,
  local,
  play,
} from "./playerTestFixture";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StoredPosition } from "../../lib/playbackPosition";

installPlayerFixture();

describe("PlayerView resume point persistence", () => {
  it(
    "Play before metadata saves nothing — " +
      "then resumes at the other device's spot",
    async () => {
      // Another device left this episode at 10:00.
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: 1_799_999_000_000,
      });
      const { media } = await mount();
      play();
      media.at(0); // metadata not in: the element's 0 is not the listener's
      await flush();
      expect(playerMocks.state.puts).toEqual([]);
      expect(local()).toBeNull();
      media.metadata();
      expect(media.m.currentTime).toBe(600);
    },
  );

  it(
    "a hide after a pause does not re-save " +
      "the paused position with a fresh clock",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(100);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      const puts = playerMocks.state.puts.length;
      expect(playerMocks.state.puts.at(-1)?.positionMs).toBe(100_000);
      // Paused, the listener carries on on the phone; this tab is hidden later.
      vi.setSystemTime(Date.now() + 60_000);
      setVisibility("hidden");
      window.dispatchEvent(new Event("pagehide"));
      document.dispatchEvent(new Event("freeze"));
      await flush();
      expect(playerMocks.state.puts.length).toBe(puts);
    },
  );

  it(
    "coming back to a paused player follows " +
      "a newer position from the other device",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(900);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      // The phone moved on to 16:40 after this pause.
      playerMocks.state.cloud.set(KEY, {
        positionMs: 1_000_000,
        durationMs: null,
        updatedAtMs: Date.now() + 5_000,
      });
      setVisibility("hidden");
      setVisibility("visible");
      await flush();
      expect(media.m.currentTime).toBe(1_000);
    },
  );

  it(
    "a recovery reload's 0 is never saved, " +
      "and leaving still saves the real spot",
    async () => {
      const { media, unmount } = await mount();
      media.metadata();
      play();
      media.at(300);
      media.fail(); // auto-recovery: load() → currentTime 0 → timeupdate
      await flush();
      expect(media.m.currentTime).toBe(0);
      media.at(0);
      await flush();
      expect(local()?.positionMs).toBe(300_000);
      expect(playerMocks.state.puts.every((p) => p.positionMs !== 0)).toBe(
        true,
      );
      unmount();
      await flush();
      expect(playerMocks.state.puts.at(-1)?.positionMs).toBe(300_000);
    },
  );

  it(
    "leaving the player flushes the last position " +
      "to the cloud (the ref is gone by then)",
    async () => {
      const { media, unmount } = await mount();
      media.metadata();
      play();
      media.at(50); // first save: local + cloud
      media.at(52); // inside the 5 s throttle: not saved yet
      await flush();
      expect(playerMocks.state.puts.map((p) => p.positionMs)).toEqual([50_000]);
      unmount();
      await flush();
      expect(playerMocks.state.puts.at(-1)?.positionMs).toBe(52_000);
    },
  );

  it(
    "a stalled (unpaused but frozen) " +
      "player never re-saves its frozen spot",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(100);
      media.at(101);
      await flush();
      const puts = playerMocks.state.puts.length;
      // Offline / buffering: still "playing", position stuck at 101 s for
      // minutes.
      for (let i = 0; i < 20; i++) {
        vi.setSystemTime(Date.now() + 30_000);
        media.at(101);
      }
      setVisibility("hidden");
      await flush();
      // at most the one real flush
      expect(playerMocks.state.puts.length).toBeLessThanOrEqual(puts + 1);
      expect(
        playerMocks.state.puts
          .slice(puts)
          .every((p) => p.positionMs === 101_000),
      ).toBe(true);
    },
  );

  it(
    "an errored player flushes at once — a hide " +
      "minutes later can't outrank the other device",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(300);
      media.at(301); // inside the 5 s save throttle: only the flush can send it
      media.fail(2); // network error; auto-recovery runs and fails to help
      await flush();
      // Flushed at once, before any hide.
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(301_000);
      const errorAt = Date.now();
      // The phone saves 10 minutes later.
      vi.setSystemTime(errorAt + 600_000);
      playerMocks.state.cloud.set(KEY, {
        positionMs: 700_000,
        durationMs: null,
        updatedAtMs: Date.now(),
      });
      setVisibility("hidden");
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(700_000);
    },
  );

  it(
    "finishing writes the start-fresh marker everywhere, " +
      "and a hide afterwards re-saves nothing",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(1_190);
      media.end();
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(0);
      expect(local()?.positionMs).toBe(0);
      const puts = playerMocks.state.puts.length;
      vi.setSystemTime(Date.now() + 60_000);
      setVisibility("hidden");
      window.dispatchEvent(new Event("pagehide"));
      await flush();
      expect(playerMocks.state.puts.length).toBe(puts);
    },
  );

  it(
    "a reload's snap back to 0 is not movement: tapping Play " +
      "on an errored player can't overwrite the other device",
    async () => {
      const { media } = await mount();
      media.metadata();
      await flush(); // cloud read settled (nothing stored): decided
      play();
      media.at(300);
      media.fail(1); // aborted: shown, not auto-recovered; flushed at 5:00 now
      await flush();
      // Ten minutes later the other device saves 9:00.
      vi.setSystemTime(Date.now() + 600_000);
      playerMocks.state.cloud.set(KEY, {
        positionMs: 540_000,
        durationMs: null,
        updatedAtMs: Date.now(),
      });
      // The user taps Play (Space → togglePlay → recoverAudio(true)): load()
      // then play() at once, so load()'s queued timeupdate sees paused=false.
      vi.setSystemTime(Date.now() + 1_000);
      fireEvent.keyDown(window, { key: " " });
      await flush();
      media.metadata(); // the reload loads, but never actually plays on
      await flush();
      setVisibility("hidden");
      window.dispatchEvent(new Event("pagehide"));
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(540_000);
    },
  );
});
