// Lines are spoken one after another, not over each other.
//
// `speech.speak` cancels whatever is sounding before it starts — right for a
// replay tap, and wrong for a turn where two characters answer: the second
// line cancelled the first mid-word, and the learner heard only the later
// one. Observed live in a three-person scene. So a scene's lines go through
// a queue: each waits for the one before it to finish, and `settled` is the
// moment the LAST of them falls silent, which is what the end-of-turn grace
// window waits on.
//
// A stop (the learner acts, leaves, or taps replay) must silence the current
// line AND drop the ones still queued — cancelling the utterance alone would
// just let the next one start. Each queued line carries the generation it was
// queued in; a stop bumps the generation, and a line from an older one
// resolves without sounding.

export interface VoiceQueue<O> {
  /** Queue one line. Resolves when it has finished — or was dropped. */
  say(text: string, opts: O): Promise<void>;
  /** Silence the current line and drop the rest. */
  stop(): void;
  /** When everything queued so far has finished. */
  settled(): Promise<void>;
}

export function voiceQueue<O extends object>(
  speak: (text: string, opts: O & { onDone(): void }) => void,
  cancel: () => void,
): VoiceQueue<O> {
  let generation = 0;
  let tail: Promise<void> = Promise.resolve();
  return {
    say(text, opts) {
      const mine = generation;
      const next = tail.then(
        () =>
          new Promise<void>((resolve) => {
            // Queued before a stop, reached after it: gone.
            if (mine !== generation) return resolve();
            speak(text, { ...opts, onDone: resolve });
          }),
      );
      tail = next;
      return next;
    },
    stop() {
      generation += 1;
      cancel();
    },
    settled() {
      return tail;
    },
  };
}
