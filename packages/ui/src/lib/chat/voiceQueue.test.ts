import { describe, expect, it } from "vitest";
import { voiceQueue } from "./voiceQueue";

/** A fake engine that records what it was asked to say and lets the test
 *  finish each utterance by hand. */
function engine() {
  const spoken: string[] = [];
  const pending: (() => void)[] = [];
  let cancelled = 0;
  return {
    spoken,
    cancelled: () => cancelled,
    speak(text: string, opts: { onDone(): void }) {
      spoken.push(text);
      pending.push(opts.onDone);
    },
    cancel() {
      cancelled += 1;
      // Like Web Speech: cancelling ends the current utterance, which fires its
      // completion.
      pending.shift()?.();
    },
    finish() {
      pending.shift()?.();
    },
  };
}
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("voiceQueue", () => {
  it(
    "does not start the second line " + "until the first has finished",
    async () => {
      // The bug: two characters answered in one turn and the learner heard only
      // the later one, because `speak` cancels whatever is sounding.
      const e = engine();
      const q = voiceQueue(e.speak, e.cancel);
      void q.say("uno", {});
      void q.say("dos", {});
      await tick();
      expect(e.spoken).toEqual(["uno"]);
      e.finish();
      await tick();
      expect(e.spoken).toEqual(["uno", "dos"]);
    },
  );

  it("settles only when the LAST line has finished", async () => {
    const e = engine();
    const q = voiceQueue(e.speak, e.cancel);
    void q.say("uno", {});
    void q.say("dos", {});
    let done = false;
    void q.settled().then(() => (done = true));
    await tick();
    e.finish();
    await tick();
    expect(done).toBe(false);
    e.finish();
    await tick();
    expect(done).toBe(true);
  });

  it("drops what is still queued when stopped", async () => {
    // Cancelling the utterance alone would just let the next one start.
    const e = engine();
    const q = voiceQueue(e.speak, e.cancel);
    void q.say("uno", {});
    void q.say("dos", {});
    await tick();
    q.stop();
    await tick();
    expect(e.spoken).toEqual(["uno"]);
    expect(e.cancelled()).toBe(1);
    // …and the queue is usable again afterwards.
    void q.say("tres", {});
    await tick();
    expect(e.spoken).toEqual(["uno", "tres"]);
  });

  it("passes the voice options through", async () => {
    const seen: Record<string, unknown>[] = [];
    const q = voiceQueue<Record<string, unknown>>(
      (_t, o) => {
        seen.push(o);
        o.onDone();
      },
      () => {},
    );
    await q.say("x", { pitch: 1.2, rate: 0.9 });
    expect(seen[0]).toMatchObject({ pitch: 1.2, rate: 0.9 });
  });
});
