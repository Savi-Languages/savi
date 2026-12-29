import type { ReaderAudio } from "./readingMediaPosition";

interface ReadingAudioEffects {
  tick(observedMediaState?: boolean): void;
  hold(): () => void;
  onPlaying(): void;
  onEnded(): void;
  onSeeked(): void;
  onError(): void;
}

export class ReadingAudioEvents {
  private timer?: ReturnType<typeof setInterval>;
  private sleepTimer?: ReturnType<typeof setTimeout>;
  private release: (() => void) | undefined;
  private handlers: [string, EventListener][] = [];
  private readonly tick: ReadingAudioEffects["tick"];
  constructor(
    private readonly audio: ReaderAudio,
    { tick, hold, onPlaying, onEnded, onSeeked, onError }: ReadingAudioEffects,
  ) {
    this.tick = tick;
    audio.preservesPitch = true;
    const listen = (name: string, fn: () => void) => {
      audio.addEventListener(name, fn);
      this.handlers.push([name, fn]);
    };
    listen("playing", () => {
      this.timer ??= setInterval(tick, 50);
      this.release ??= hold();
      onPlaying();
      tick(true);
    });
    listen("pause", () => {
      this.stopPolling();
      this.releaseAudio();
      tick();
    });
    listen("ended", () => {
      this.stopPolling();
      onEnded();
    });
    for (const event of [
      "timeupdate",
      "loadedmetadata",
      "durationchange",
      "progress",
      "canplay",
    ])
      listen(event, () => tick(true));
    listen("seeked", onSeeked);
    listen("error", () => {
      this.stopPolling();
      this.releaseAudio();
      onError();
    });
    if (!audio.paused && !audio.ended) this.timer = setInterval(tick, 50);
  }

  stopPolling() {
    clearInterval(this.timer);
    this.timer = undefined;
  }
  releaseAudio() {
    this.release?.();
    this.release = undefined;
  }
  setSleep(minutes: number | null) {
    clearTimeout(this.sleepTimer);
    const deadline =
      minutes && minutes > 0 ? Date.now() + minutes * 60000 : null;
    if (deadline !== null) {
      const expire = () => {
        const remaining = deadline - Date.now();
        if (remaining > 0) this.sleepTimer = setTimeout(expire, remaining);
        else this.tick();
      };
      this.sleepTimer = setTimeout(expire, deadline - Date.now());
    }
    this.audio.setSleepDeadline?.(deadline);
    return deadline;
  }
  clearSleep() {
    clearTimeout(this.sleepTimer);
  }
  dispose() {
    for (const [name, fn] of this.handlers)
      this.audio.removeEventListener(name, fn);
    this.releaseAudio();
  }
}
