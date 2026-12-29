// @vitest-environment jsdom
import {
  installPlayerFixture,
  playerMocks,
  settingsApi,
  KEY,
  flush,
  setVisibility,
  mount,
  play,
} from "./playerTestFixture";
import { setCondensedPlayback } from "../../lib/condensedPlayback";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { StoredPosition } from "../../lib/playbackPosition";

installPlayerFixture();

describe("PlayerView seek and engagement tracking", () => {
  it(
    "a condensed intro skip is not listening: " +
      "a late answer is still followed",
    async () => {
      playerMocks.state.introMs = 45_000;
      setCondensedPlayback(settingsApi, true);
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
      media.at(0); // the automatic skip jumps to the first dialogue at 0:45
      await flush();
      expect(media.m.currentTime).toBe(45);
      media.at(46); // one second of real listening
      release();
      await flush();
      // Followed to 10:00 — and condensed playback then skips the gap there to
      // the next line, at 10:05.
      expect(media.m.currentTime).toBe(605);
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(600_000);
    },
  );

  it(
    "Play anchors the engagement " + "clock where playback (re)starts",
    async () => {
      // A lock-screen resume never runs the rAF loop; without this sample the
      // next screen-off tick finds no anchor and credits nothing for the gap.
      const { media } = await mount();
      media.metadata();
      media.m.currentTime = 42;
      playerMocks.state.clockSamples.length = 0;
      play();
      expect(playerMocks.state.clockSamples).toContain(42);
    },
  );

  it(
    "a seek samples the clock right " + "before AND right after the jump",
    async () => {
      const { media } = await mount();
      media.metadata();
      media.m.currentTime = 10;
      playerMocks.state.clockSamples.length = 0;
      fireEvent.change(screen.getByLabelText("Seek"), {
        target: { value: "600000" },
      });
      expect(playerMocks.state.clockSamples).toEqual([10, 600]);
    },
  );
});

describe("PlayerView seek bar: scrub, then commit", () => {
  const seekBar = () => screen.getByLabelText("Seek") as HTMLInputElement;

  it.each(["pause", "timeupdate"])(
    "shows the settled position on a batched background %s",
    async (event) => {
      const { media, container } = await mount();
      const audio = container.querySelector("audio")!;
      act(() => media.metadata());
      if (event === "pause") play();
      act(() => {
        setVisibility("hidden");
        media.at(10);
      });
      expect(seekBar().value).toBe("10000");

      // A suspended WebView can deliver several seconds of playback in
      // one turn. A paused status refresh may have no preceding play event.
      media.m.currentTime = 14.321;
      media.m.paused = true;
      if (event === "pause") fireEvent.pause(audio);
      else fireEvent.timeUpdate(audio);
      act(() => setVisibility("visible"));
      await flush();

      const bar = seekBar();
      expect(bar.value).toBe("14321");
      expect(bar.previousElementSibling?.textContent).toBe("0:14");
      expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
    },
  );

  it("still throttles the clock while playing", async () => {
    const { media, container } = await mount();
    act(() => media.metadata());
    play();
    act(() => media.at(10));
    media.m.currentTime = 10.05;
    fireEvent.timeUpdate(container.querySelector("audio")!);
    expect(seekBar().value).toBe("10000");
    act(() => media.at(10.2));
    expect(seekBar().value).toBe("10200");
  });

  it(
    "dragging only previews; the audio seeks ONCE, " +
      "on release, to where the finger let go",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(2);
      // reanchoredSeek samples the clock twice per seek
      playerMocks.state.clockSamples.length = 0;
      fireEvent.pointerDown(seekBar());
      // The finger lands near the knob, then slides to the middle.
      for (const ms of [0, 225_000, 611_000, 589_000, 900_000]) {
        fireEvent.change(seekBar(), { target: { value: String(ms) } });
      }
      expect(media.m.currentTime).toBe(2); // nothing seeked yet — not even to 0
      expect(playerMocks.state.clockSamples).toEqual([]);
      expect(seekBar().value).toBe("900000"); // but the bar follows the finger
      fireEvent.pointerUp(seekBar());
      expect(media.m.currentTime).toBe(900);
      expect(playerMocks.state.clockSamples).toHaveLength(2); // one seek
    },
  );

  it(
    "playback updates never pull the " + "knob out from under the finger",
    async () => {
      const { media } = await mount();
      media.metadata();
      play();
      media.at(2);
      fireEvent.pointerDown(seekBar());
      fireEvent.change(seekBar(), { target: { value: "900000" } });
      media.at(3); // the episode keeps playing while you drag
      media.at(4);
      await flush();
      expect(seekBar().value).toBe("900000");
    },
  );

  it("a cancelled touch restores the playback position", async () => {
    const { media } = await mount();
    media.metadata();
    fireEvent.pointerDown(seekBar());
    fireEvent.change(seekBar(), { target: { value: "600000" } });
    fireEvent.pointerCancel(seekBar());
    expect(media.m.currentTime).toBe(0);
    expect(seekBar().value).toBe("0");
  });

  it("keyboard steps (no pointer) seek at once", async () => {
    const { media } = await mount();
    media.metadata();
    fireEvent.change(seekBar(), { target: { value: "30000" } });
    expect(media.m.currentTime).toBe(30);
  });
});

describe("PlayerView: a seek made while the episode is still opening", () => {
  it(
    "wins over the saved resume point, " +
      "even when durationchange fires before loadedmetadata",
    async () => {
      // Reproduced in real Chrome over the streaming player: the held seek was
      // applied on durationchange, then loadedmetadata saw nothing held and
      // restored the saved spot over it.
      playerMocks.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 300_000,
          durationMs: 1_200_000,
          updatedAtMs: Date.now() - 1_000,
        }),
      );
      const { media } = await mount();
      const sets: number[] = [];
      const el = playerMocks.state.audio!;
      const desc = Object.getOwnPropertyDescriptor(el, "currentTime")!;
      Object.defineProperty(el, "currentTime", {
        get: desc.get,
        set: (v: number) => {
          sets.push(v);
          desc.set!.call(el, v);
        },
        configurable: true,
      });
      fireEvent.change(screen.getByLabelText("Seek"), {
        target: { value: "900000" },
      });
      media.streamMetadata();
      await flush();
      expect(media.m.currentTime).toBe(900);
      expect(sets).not.toContain(300); // never even visited the resume point
    },
  );

  it("without a saved spot, it lands there too", async () => {
    const { media } = await mount();
    fireEvent.change(screen.getByLabelText("Seek"), {
      target: { value: "900000" },
    });
    media.streamMetadata();
    await flush();
    expect(media.m.currentTime).toBe(900);
  });
});

describe(
  "PlayerView: the bar shows the seek " +
    "target until the element confirms it",
  () => {
    const seekBar = () => screen.getByLabelText("Seek") as HTMLInputElement;

    it(
      "an engine that reports 0 while a seek is " +
        "pending doesn't drag the bar back to 0:00",
      async () => {
        // What a phone browser does over the stream: right after the seek,
        // before the target's audio has arrived, currentTime still reads 0.
        const { media } = await mount();
        media.metadata();
        fireEvent.change(seekBar(), { target: { value: "900000" } });
        media.at(0); // timeupdate, reading 0
        media.at(0);
        await flush();
        expect(seekBar().value).toBe("900000");
        expect(screen.getByText("15:00")).toBeTruthy();
        // The element lands; from then on the bar follows it again.
        media.at(900.5);
        media.at(905);
        await flush();
        expect(seekBar().value).toBe("905000");
      },
    );

    it(
      "the same while playing: the bar holds the target, " +
        "then follows playback from it",
      async () => {
        const { media } = await mount();
        media.metadata();
        play();
        media.at(2);
        fireEvent.change(seekBar(), { target: { value: "600000" } });
        media.at(2.1); // stale reading before the seek lands
        await flush();
        expect(seekBar().value).toBe("600000");
        media.at(601);
        await flush();
        expect(seekBar().value).toBe("601000");
      },
    );

    it(
      "if playback clearly runs from somewhere else, " +
        "the bar tells the truth",
      async () => {
        // A seek the engine refused: audio plays on from where it was. Showing
        // the target forever would be a lie.
        const { media } = await mount();
        media.metadata();
        play();
        fireEvent.change(seekBar(), { target: { value: "600000" } });
        // steadily advancing, nowhere near 600
        for (const t of [3, 6, 9, 12]) media.at(t);
        await flush();
        expect(Number(seekBar().value)).toBeLessThan(20_000);
      },
    );
  },
);

describe("PlayerView held resume positions", () => {
  it(
    "a newer cloud answer replaces a held automatic " +
      "restore (element knows only 0:30 yet)",
    async () => {
      // This device saved 5:00 a while ago; the other device has 10:00 since.
      playerMocks.state.storage.setItem(
        "savi.pos:cap-1",
        JSON.stringify({
          positionMs: 300_000,
          durationMs: 1_200_000,
          updatedAtMs: Date.now() - 60_000,
        }),
      );
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 1_000,
      });
      const { media } = await mount();
      media.m.duration = 30; // native <audio src> over an unindexed file
      media.metadata();
      await flush();
      expect(media.m.currentTime).toBe(0); // 5:00 held
      release();
      await flush();
      media.grow(1_000);
      await flush();
      expect(media.m.currentTime).toBe(600); // was 300
      play();
      media.at(601);
      vi.setSystemTime(Date.now() + 6_000);
      media.at(606);
      fireEvent.click(screen.getByRole("button", { name: "Pause" }));
      await flush();
      expect(
        (playerMocks.state.cloud.get(KEY) as StoredPosition).positionMs,
      ).toBe(606_000); // was 306,000
    },
  );

  it(
    "…but never replaces a seek the " + "listener made that is still held",
    async () => {
      let release!: () => void;
      playerMocks.state.gate = new Promise((r) => (release = r));
      playerMocks.state.cloud.set(KEY, {
        positionMs: 600_000,
        durationMs: null,
        updatedAtMs: Date.now() - 1_000,
      });
      const { media } = await mount();
      media.m.duration = 30;
      media.metadata();
      await flush();
      fireEvent.change(screen.getByLabelText("Seek"), {
        target: { value: "900000" },
      }); // held
      release();
      await flush();
      media.grow(1_000);
      await flush();
      expect(media.m.currentTime).toBe(900);
    },
  );
});
