export interface SubtitleTranslationCache {
  translation(
    source: string,
    target: string,
    text: string,
  ): Promise<string | undefined>;
  saveTranslation(
    source: string,
    target: string,
    text: string,
    value: string,
  ): Promise<unknown>;
}

export type SubtitleTranslator = (
  text: string,
  target: string,
  source: string,
) => Promise<{ text: string }>;

interface QueuedTranslation {
  key: string;
  priority: "foreground" | "background";
  run: () => Promise<void>;
}

interface PendingTranslation {
  promise: Promise<string>;
  priority: "foreground" | "background";
  queued?: QueuedTranslation;
}

/**
 * Cache-first, bounded translation work for episode subtitles.
 *
 * A transcript can contain hundreds of display groups. The player requests
 * only visible/active groups, and this loader makes those requests safe to
 * repeat while limiting the cloud provider to a small number of concurrent
 * calls.
 */
export class SubtitleTranslationLoader {
  private readonly pending = new Map<string, PendingTranslation>();
  private readonly foregroundQueue: QueuedTranslation[] = [];
  private readonly backgroundQueue: QueuedTranslation[] = [];
  private active = 0;
  private activeBackground = 0;

  constructor(
    private readonly cache: SubtitleTranslationCache,
    private readonly translate: SubtitleTranslator,
    private readonly concurrency = 2,
  ) {
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw Error("Translation concurrency must be at least one.");
    }
  }

  load(source: string, target: string, rawText: string): Promise<string> {
    return this.request(source, target, rawText, "foreground");
  }

  /** Warm a translation without surfacing provider failures to the reader. */
  prefetch(source: string, target: string, rawText: string): Promise<void> {
    return this.request(source, target, rawText, "background").then(
      () => undefined,
      () => undefined,
    );
  }

  private request(
    source: string,
    target: string,
    rawText: string,
    priority: "foreground" | "background",
  ): Promise<string> {
    const text = rawText.trim();
    if (!text) return Promise.reject(Error("No subtitle text to translate."));
    const key = JSON.stringify([source, target, text]);
    const existing = this.pending.get(key);
    if (existing) {
      if (priority === "foreground" && existing.priority === "background") {
        existing.priority = "foreground";
        const queued = existing.queued;
        if (queued) {
          const index = this.backgroundQueue.indexOf(queued);
          if (index >= 0) {
            this.backgroundQueue.splice(index, 1);
            queued.priority = "foreground";
            this.foregroundQueue.push(queued);
            this.drain();
          }
        }
      }
      return existing.promise;
    }

    const state = {} as PendingTranslation;
    const request = this.cache
      .translation(source, target, text)
      .then(
        (saved) =>
          saved?.trim() || this.enqueue(key, state, source, target, text),
      )
      .finally(() => this.pending.delete(key));
    state.promise = request;
    state.priority = priority;
    this.pending.set(key, state);
    return request;
  }

  private enqueue(
    key: string,
    state: PendingTranslation,
    source: string,
    target: string,
    text: string,
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const queued: QueuedTranslation = {
        key,
        priority: state.priority,
        run: async () => {
          try {
            const response = await this.translate(text, target, source);
            const translated = response.text.trim();
            if (!translated) throw Error("No translation returned. Try again.");
            await this.cache.saveTranslation(source, target, text, translated);
            resolve(translated);
          } catch (error) {
            reject(error);
          }
        },
      };
      state.queued = queued;
      const queue =
        state.priority === "foreground"
          ? this.foregroundQueue
          : this.backgroundQueue;
      queue.push(queued);
      this.drain();
    });
  }

  private drain(): void {
    while (this.active < this.concurrency) {
      const next =
        this.foregroundQueue.shift() ??
        (this.activeBackground < Math.max(1, this.concurrency - 1)
          ? this.backgroundQueue.shift()
          : undefined);
      if (!next) return;
      const pending = this.pending.get(next.key);
      if (pending) pending.queued = undefined;
      this.active += 1;
      if (next.priority === "background") this.activeBackground += 1;
      void next.run().finally(() => {
        this.active -= 1;
        if (next.priority === "background") this.activeBackground -= 1;
        this.drain();
      });
    }
  }
}
