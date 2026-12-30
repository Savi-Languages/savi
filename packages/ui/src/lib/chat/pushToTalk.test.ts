import { describe, expect, it, vi } from "vitest";
import { createPushToTalk, MIN_CLIP_BYTES } from "./pushToTalk";
import type { Recording } from "./mic";

/** A recording whose open, stop and abort are all observable. */
function fakeRecording(bytes = MIN_CLIP_BYTES) {
  const abort = vi.fn();
  const stop = vi.fn(async () => new Blob([new Uint8Array(bytes)]));
  return { rec: { stop, abort } as unknown as Recording, abort, stop };
}

/** Let pending microtasks run — a press and a release never land in the same
 *  tick in a browser, and pretending they do tests a case that cannot happen
 *  while missing the one that does. */
const opened = () => new Promise<void>((r) => setTimeout(r, 0));

/** A start that resolves only when `open()` is called. */
function deferred() {
  let open!: (r: Recording) => void;
  const promise = new Promise<Recording>((resolve) => {
    open = resolve;
  });
  return { start: () => promise, open };
}

describe("createPushToTalk", () => {
  it("returns the clip for an ordinary press and release", async () => {
    const ptt = createPushToTalk();
    const { rec, stop } = fakeRecording();
    ptt.press(async () => rec);
    expect(ptt.held()).toBe(true);
    await opened();
    const out = await ptt.release();
    expect(stop).toHaveBeenCalledOnce();
    expect(out).toMatchObject({ kind: "clip" });
    expect(out.kind === "clip" && out.blob.size).toBe(MIN_CLIP_BYTES);
    expect(ptt.held()).toBe(false);
  });

  it("aborts a recording released before the microphone opened", async () => {
    // THE BUG. `getUserMedia` is async, and a release that beat it left the
    // recorder running with nobody holding it — microphone lit until the cap,
    // chunks never collected, and the next release resolving an empty blob.
    const ptt = createPushToTalk();
    const { rec, abort, stop } = fakeRecording();
    const d = deferred();
    ptt.press(d.start);
    const released = ptt.release();
    d.open(rec);

    expect(await released).toEqual({ kind: "too_short" });
    expect(abort).toHaveBeenCalledOnce();
    expect(stop).not.toHaveBeenCalled();
    expect(ptt.held()).toBe(false);
  });

  it(
    "is idempotent on release, " + "because mouseup and mouseleave both fire",
    async () => {
      const ptt = createPushToTalk();
      const { rec, stop } = fakeRecording();
      ptt.press(async () => rec);
      await opened();
      expect((await ptt.release()).kind).toBe("clip");
      // IDLE, not "too short". Folding these together made every successful
      // recording end with "Didn't catch that" as the pointer left the button.
      expect(await ptt.release()).toEqual({ kind: "idle" });
      expect(stop).toHaveBeenCalledOnce();
    },
  );

  it("ignores a second press while one is held", async () => {
    const ptt = createPushToTalk();
    const first = fakeRecording();
    const second = fakeRecording();
    ptt.press(async () => first.rec);
    ptt.press(async () => second.rec);
    await opened();
    await ptt.release();
    expect(first.stop).toHaveBeenCalledOnce();
    expect(second.stop).not.toHaveBeenCalled();
  });

  it("never delivers a late opening from the previous press", async () => {
    const ptt = createPushToTalk();
    const d = deferred();
    const previous = fakeRecording();
    const current = fakeRecording();
    ptt.press(d.start);
    const first = ptt.release();
    ptt.press(async () => current.rec);
    d.open(previous.rec);
    expect(await first).toEqual({ kind: "too_short" });
    expect(previous.abort).toHaveBeenCalledOnce();
    expect(previous.stop).not.toHaveBeenCalled();
    expect(ptt.held()).toBe(true);
    expect((await ptt.release()).kind).toBe("clip");
    expect(current.stop).toHaveBeenCalledOnce();
  });

  it("ignores a cancelled permission failure on a later press", async () => {
    const ptt = createPushToTalk();
    let deny!: (error: Error) => void;
    ptt.press(
      () =>
        new Promise((_, reject) => {
          deny = reject;
        }),
    );
    ptt.cancel();
    const current = fakeRecording();
    ptt.press(async () => current.rec);
    await opened();
    deny(Error("Cancelled permission"));
    await opened();
    expect(ptt.held()).toBe(true);
    expect((await ptt.release()).kind).toBe("clip");
    expect(current.stop).toHaveBeenCalledOnce();
  });

  it("aborts a press released in the same tick it started", async () => {
    // Not reachable from a real button, but it is the same code path as a
    // release that beats the device open — and the safe outcome for a press
    // that captured nothing is to let go of the microphone.
    const ptt = createPushToTalk();
    const { rec, abort } = fakeRecording();
    ptt.press(async () => rec);
    expect(await ptt.release()).toEqual({ kind: "too_short" });
    expect(abort).toHaveBeenCalledOnce();
  });

  it("releases with nothing when there was no press", async () => {
    expect(await createPushToTalk().release()).toEqual({ kind: "idle" });
  });

  it("refuses a clip too small to hold speech", async () => {
    // A container header with no audio is a few hundred bytes, and Whisper
    // answers it with a 400 that reaches the learner as "all speech providers
    // failed" — a frightening sentence for a button pressed too briefly.
    const ptt = createPushToTalk();
    const { rec } = fakeRecording(200);
    ptt.press(async () => rec);
    await opened();
    expect(await ptt.release()).toEqual({ kind: "too_short" });
  });

  it("lets a failed open surface, and stops being held", async () => {
    const ptt = createPushToTalk();
    ptt.press(async () => {
      throw new Error("denied");
    });
    await opened();
    // The rejection is the caller's to report; what matters here is that a
    // failed open does not leave the button stuck down.
    await expect(ptt.release()).rejects.toThrow("denied");
    expect(ptt.held()).toBe(false);
  });
});

describe("cancel", () => {
  it("discards a cancelled press instead of sending it later", async () => {
    // A cancelled touch fires no touchend. The press stayed "held" until the
    // 60s cap, and the NEXT release uploaded audio nobody was holding for.
    const ptt = createPushToTalk();
    const { rec, abort, stop } = fakeRecording();
    ptt.press(async () => rec);
    await opened();
    ptt.cancel();
    await opened();
    expect(abort).toHaveBeenCalledOnce();
    expect(ptt.held()).toBe(false);
    expect(await ptt.release()).toEqual({ kind: "idle" });
    expect(stop).not.toHaveBeenCalled();
  });

  it(
    "releases a microphone still opening " + "when the press was cancelled",
    async () => {
      const ptt = createPushToTalk();
      const { rec, abort } = fakeRecording();
      const d = deferred();
      ptt.press(d.start);
      ptt.cancel();
      d.open(rec);
      await opened();
      expect(abort).toHaveBeenCalled();
    },
  );
});
