import { sentenceWindow } from "@savi/shared/sentence-playback";
import {
  activeReadingIndex,
  mostRecentReadingIndex,
  type ReadingSentence,
} from "./reading";

export class ReadingPassages {
  constructor(
    private readonly sentences: ReadingSentence[],
    private readonly dialogue: readonly number[] | undefined,
  ) {}

  recent(time: number) {
    const i = mostRecentReadingIndex(this.sentences, time);
    return this.dialogue?.[i] ?? i;
  }
  // While advancing sentence by sentence, borrow silence but never play
  // the start of the next line twice or re-arm the preceding boundary.
  playback(index: number, durationMs: number) {
    const { startMs, endMs } = this.sentences[index];
    const span = sentenceWindow(startMs!, endMs!, durationMs);
    const previous = this.sentences[index - 1]?.endMs ?? 0;
    const following = this.sentences[index + 1]?.startMs ?? Infinity;
    return {
      startMs: Math.min(startMs!, Math.max(span.startMs, previous)),
      endMs: Math.min(span.endMs, Math.max(endMs!, following)),
    };
  }
  next(after: number, durationMs: number, fromMs = 0) {
    return this.sentences.findIndex(
      (s, i) =>
        i > after &&
        s.startMs !== undefined &&
        s.startMs >= fromMs &&
        s.startMs < durationMs &&
        (!this.dialogue || this.dialogue[i] === i),
    );
  }
  boundaryAfter(time: number, durationMs: number) {
    const active = activeReadingIndex(this.sentences, time);
    const i = this.dialogue?.[active] ?? active;
    return i >= 0 && time < this.sentences[i].endMs!
      ? i
      : this.next(this.recent(time), durationMs, time);
  }
  stopAfter(time: number, duration: number, finalPass = false) {
    const index = this.boundaryAfter(time, duration);
    if (index < 0 || (finalPass && this.next(index, duration) < 0)) return;
    return { index, endMs: this.playback(index, duration).endMs };
  }
  repeatAfter(
    current: number,
    duration: number,
    pass: number,
    count: number | "infinite" = 1,
  ) {
    return count === "infinite" || pass < count
      ? { index: current, pass: pass + 1 }
      : { index: this.next(current, duration), pass: 1 };
  }
  replayIndex(
    time: number,
    waitingAfter: number | undefined,
    previous: boolean,
    durationMs: number,
  ) {
    let i = waitingAfter ?? this.recent(time);
    if (previous) {
      for (let n = i - 1; n >= 0; n--) {
        if (this.sentences[n].startMs === undefined) continue;
        const previousIndex = this.dialogue?.[n] ?? n;
        if (previousIndex >= 0) i = previousIndex;
        break;
      }
    }
    if (i < 0) i = this.next(-1, durationMs);
    return i;
  }
}
