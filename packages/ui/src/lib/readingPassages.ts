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
