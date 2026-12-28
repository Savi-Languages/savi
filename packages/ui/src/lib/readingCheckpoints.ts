// Media time can jump or run at double speed. Limit cloud requests by
// elapsed wall time and always preserve the latest local resume point.
export class ReadingCheckpoints {
  private playing = false;
  private nextSync = 0;
  constructor(private savedMs: number) {}

  sample(timeMs: number, playing: boolean, now: number) {
    const stopped = this.playing && !playing;
    this.playing = playing;
    if (!this.nextSync) this.nextSync = now + 30000;
    if (!playing) {
      if (!stopped && timeMs === this.savedMs) return;
      this.savedMs = timeMs;
      this.nextSync = 0;
      return "sync";
    }
    if (now >= this.nextSync) {
      this.nextSync = now + 30000;
      if (timeMs === this.savedMs) return;
      this.savedMs = timeMs;
      return "sync";
    }
    if (Math.abs(timeMs - this.savedMs) < 3000) return;
    this.savedMs = timeMs;
    return "checkpoint";
  }
}
