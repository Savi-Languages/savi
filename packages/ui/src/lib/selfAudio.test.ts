import { beforeEach, describe, expect, it, vi } from "vitest";
import { SelfAudioReporter } from "./selfAudio";

// The reporter tells the daemon when Savi itself is making sound, so ambient
// capture can suppress EVERYTHING for as long as it lasts. Two consumers
// overlap in practice (a card spoken while the re-listen player runs), so
// holds are counted rather than boolean.

function reporter() {
  const sent: boolean[] = [];
  const r = new SelfAudioReporter({
    post: (playing) => {
      sent.push(playing);
      return Promise.resolve();
    },
    pingMs: 5_000,
  });
  return { r, sent };
}

describe("SelfAudioReporter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it("reports the start and the end of a sound", () => {
    const { r, sent } = reporter();
    const release = r.hold();
    expect(sent).toEqual([true]);
    release();
    expect(sent).toEqual([true, false]);
  });

  it("keeps saying so while the sound lasts", () => {
    // The daemon's hold is a deadline, not a latch: without a keepalive it
    // expires and ambient starts recording the reviewer's voice again.
    const { r, sent } = reporter();
    r.hold();
    vi.advanceTimersByTime(12_000);
    expect(sent).toEqual([true, true, true]);
  });

  it("stops pinging once released", () => {
    const { r, sent } = reporter();
    const release = r.hold();
    release();
    sent.length = 0;
    vi.advanceTimersByTime(30_000);
    expect(sent).toEqual([]);
  });

  it("only releases when the last holder is done", () => {
    // A card spoken over the player: whichever finishes first must not
    // un-suppress ambient while the other is still audible.
    const { r, sent } = reporter();
    const releasePlayer = r.hold();
    const releaseSpeech = r.hold();
    // The second hold rides the first report — the daemon is already holding.
    expect(sent).toEqual([true]);

    releaseSpeech();
    expect(sent).toEqual([true]); // player still playing

    releasePlayer();
    expect(sent).toEqual([true, false]);
  });

  it("ignores a release called twice", () => {
    // React effect cleanups and audio events both fire; double-release must
    // not drop a hold somebody else still owns.
    const { r, sent } = reporter();
    const releaseA = r.hold();
    const releaseB = r.hold();
    releaseA();
    releaseA();
    expect(sent).toEqual([true]); // B still holds
    releaseB();
    expect(sent).toEqual([true, false]);
  });

  it("survives a daemon that isn't there", async () => {
    // The web host has no daemon at all, and the desktop one can be down.
    // Reporting is best-effort: never throw into a card or a player.
    const r = new SelfAudioReporter({
      post: () => Promise.reject(new Error("could not reach localhost:4030")),
      pingMs: 5_000,
    });
    const release = r.hold();
    vi.advanceTimersByTime(10_000);
    expect(() => release()).not.toThrow();
    await Promise.resolve();
  });
});
