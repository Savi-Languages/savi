import { vi, afterEach } from "vitest";

class AudioStub extends EventTarget {
  currentTime = 0;
  duration = 20;
  playbackRate = 1;
  preservesPitch = false;
  paused = true;
  ended = false;
  pauseCalls = 0;
  async play() {
    this.paused = false;
    this.dispatchEvent(new Event("play"));
    this.dispatchEvent(new Event("playing"));
  }
  pause() {
    this.pauseCalls++;
    this.paused = true;
    this.dispatchEvent(new Event("pause"));
  }
}
const sentences = [
  { text: "A", startMs: 1000, endMs: 3000 },
  { text: "B", startMs: 4000, endMs: 7000 },
];
afterEach(() => vi.useRealTimers());

export { AudioStub, sentences };
