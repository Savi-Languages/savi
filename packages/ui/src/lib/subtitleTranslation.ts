export interface SubtitleTranslationCache {
  translation(source: string, target: string, text: string): Promise<string | undefined>;
  saveTranslation(source: string, target: string, text: string, value: string): Promise<unknown>;
}

export type SubtitleTranslator = (
  text: string,
  target: string,
  source: string,
) => Promise<{ text: string }>;

interface QueuedTranslation {
  run: () => Promise<void>;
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
  private readonly pending = new Map<string, Promise<string>>();
  private readonly queue: QueuedTranslation[] = [];
  private active = 0;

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
    const text = rawText.trim();
    if (!text) return Promise.reject(Error("No subtitle text to translate."));
    const key = JSON.stringify([source, target, text]);
    const existing = this.pending.get(key);
    if (existing) return existing;

    const request = this.cache
      .translation(source, target, text)
      .then((saved) => saved?.trim() || this.enqueue(source, target, text))
      .finally(() => this.pending.delete(key));
    this.pending.set(key, request);
    return request;
  }

  private enqueue(source: string, target: string, text: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      this.queue.push({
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
      });
      this.drain();
    });
  }

  private drain(): void {
    while (this.active < this.concurrency) {
      const next = this.queue.shift();
      if (!next) return;
      this.active += 1;
      void next.run().finally(() => {
        this.active -= 1;
        this.drain();
      });
    }
  }
}
