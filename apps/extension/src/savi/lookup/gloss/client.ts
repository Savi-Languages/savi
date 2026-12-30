import type {
    SaviCommand,
    SaviGlossLineMessage,
    SaviGlossLineResponse,
    SaviGlossTranslateMessage,
    SaviGlossTranslateResponse,
    SaviWarmProjectionsMessage,
    SaviWarmProjectionsResponse,
} from '../../messages';
import { isReasonableGloss, labelsFrom, skipSummary } from './decisions';

// The language to gloss INTO (the user's known language). English for the two
// dogfooders; a `glossLanguage` roaming setting is a later refinement.
const GLOSS_LANGUAGE = 'en';

const MAX_CONCURRENT_TRANSLATIONS = 4;
// Space successive translate dispatches so bursts stay under provider rate limits
// (~500 requests/min at 120ms). Cache hits and already-settled lines don't dispatch.
// PRIORITY calls (the on-screen line, hover) skip this gate — it exists to tame
// prefetch bursts, and a cumulative FIFO gate would make user-facing calls wait
// behind the whole prefetch backlog.
const MIN_DISPATCH_INTERVAL_MS = 120;
// Hard ceiling on one translate round-trip. Without it, a hung background request
// (an MV3 worker restart, a fetch that never settles) leaks a concurrency slot
// FOREVER — four leaks and all glossing starves for the rest of the page session.
const TRANSLATE_TIMEOUT_MS = 10000;

/** `promise`, or a rejection after `ms` — so a hung await can't hold resources
 *  forever. The underlying work may still settle later; its result is discarded. */
const withTimeout = <T>(promise: Promise<T>, ms: number): Promise<T> =>
    Promise.race([
        promise,
        new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
    ]);

const sendToBackground = <R>(
    message: SaviGlossLineMessage | SaviGlossTranslateMessage | SaviWarmProjectionsMessage
): Promise<R> => {
    const command: SaviCommand<typeof message> = { sender: 'savi-video', message };
    return browser.runtime.sendMessage(command) as Promise<R>;
};

export type GlossRequestSkipReason = 'call-failed' | 'all-skipped' | 'no-analyzer';

export class GlossClient {
    // The inline and hover paths use separate keys in the resolved-word cache.
    private _wordGloss = new Map<string, string>();
    // Simple concurrency gate over the per-word translate calls.
    private _active = 0;
    private _waiters: Array<{ run: () => void; priority: boolean }> = [];
    // Rate gate: the earliest time the next dispatch may start (min-interval spacing).
    private _nextDispatchMs = 0;

    constructor(
        private readonly _targetLang: () => string,
        private readonly _refreshTargetLang: () => Promise<void>,
        private readonly _why: (kind: GlossRequestSkipReason, reason: string) => void
    ) {}

    resetCache(): void {
        this._wordGloss = new Map();
    }

    warmProjections(): void {
        void sendToBackground<SaviWarmProjectionsResponse>({
            command: 'savi-warm-projections',
            lang: this._targetLang(),
        }).catch(() => {});
    }

    /** Ask the cloud to decide + label one line. Returns surface → label for
     *  the words that should be glossed; empty when the call failed (the caller
     *  then retries a bounded number of times, then settles plain).
     *
     *  A failure must NOT fall back to "gloss every candidate". The old client
     *  did exactly that when its known-set fetch failed, and combined with the
     *  surface-vs-lemma bug the fallback was indistinguishable from working
     *  normally — which is a large part of why this shipped unnoticed. */
    async glossLine(line: string, words: string[], priority: boolean): Promise<Map<string, string>> {
        const cached = words
            .map((w) => [w, this._wordGloss.get(`${w} ${line}`)] as const)
            .filter(([, g]) => g !== undefined) as [string, string][];
        if (cached.length === words.length) {
            return new Map(cached); // fully served from the per-line cache
        }
        if (!priority) {
            await this._rateGate();
        }
        await this._acquire(priority);
        try {
            await this._refreshTargetLang();
            const response = await withTimeout(
                sendToBackground<SaviGlossLineResponse>({
                    command: 'savi-gloss-line',
                    lang: this._targetLang(),
                    glossLang: GLOSS_LANGUAGE,
                    line,
                    words,
                }),
                TRANSLATE_TIMEOUT_MS
            );
            if (!response?.words) {
                // Signed out, cloud unreachable, or a deployment predating
                // /v2/gloss. Distinct from "you know these words" — that case
                // returns decisions, all skipped.
                this._why('call-failed', `call returned no decisions for ${words.length} word(s)`);
                return new Map();
            }
            // The common, healthy reason for a bare line: the learner already
            // knows every word on it. Said explicitly so it can never again be
            // confused with a broken pipeline.
            //
            // Counted BY REASON, never word by word. The candidates are exactly
            // the line's content words, so listing them would reconstruct what
            // the user is watching — the transcript-snippet tier that hard
            // constraint #2 keeps independently toggleable rather than emitting
            // by default. "known: 4" answers the diagnostic question ("was it
            // suppressed or broken?") without carrying any of the content.
            const skipped = response.words.filter((w) => w.skip);
            if (skipped.length === response.words.length) {
                // The server's request-level verdict gets its own line: it
                // names the ONE thing actually wrong (the language), where the
                // generic summary reads as per-word noise.
                if (response.words.some((w) => w.skip === 'no-analyzer')) {
                    this._why(
                        'no-analyzer',
                        `glossing unavailable — savi has no analyzer for ${JSON.stringify(this._targetLang())} ` +
                            `(unsupported or stale target language; it re-checks every line)`
                    );
                } else {
                    this._why('all-skipped', `all ${skipped.length} word(s) skipped — ${skipSummary(response.words)}`);
                }
            }
            const labels = labelsFrom(response.words);
            for (const [word, gloss] of labels) {
                this._wordGloss.set(`${word} ${line}`, gloss);
            }
            return labels;
        } catch {
            return new Map();
        } finally {
            this._release();
        }
    }

    async translate(word: string, context: string, priority: boolean): Promise<string | undefined> {
        const key = `${word}\u0000${context}`;
        const cached = this._wordGloss.get(key);
        if (cached !== undefined) {
            return cached; // a previously-resolved word never re-hits the network
        }
        if (!priority) {
            await this._rateGate(); // prefetch only — user-facing calls must not queue behind it
        }
        await this._acquire(priority);
        try {
            const response = await withTimeout(
                sendToBackground<SaviGlossTranslateResponse>({
                    command: 'savi-gloss-translate',
                    word,
                    targetLang: this._targetLang(),
                    glossLang: GLOSS_LANGUAGE,
                    context,
                }),
                TRANSLATE_TIMEOUT_MS
            );
            const gloss = response?.text?.trim();
            // Keep it only if it's a plausible LABEL — drop an LLM ramble (a
            // paragraph of senses/alternatives) rather than render it over a word.
            if (gloss && isReasonableGloss(gloss)) {
                this._wordGloss.set(key, gloss);
                return gloss;
            }
            return undefined;
        } catch {
            return undefined;
        } finally {
            this._release();
        }
    }

    // Space successive dispatches so bursts stay under provider rate limits.
    private _rateGate(): Promise<void> {
        const now = Date.now();
        const at = Math.max(now, this._nextDispatchMs);
        this._nextDispatchMs = at + MIN_DISPATCH_INTERVAL_MS;
        const wait = at - now;
        return wait > 0 ? new Promise((resolve) => setTimeout(resolve, wait)) : Promise.resolve();
    }

    // Bound the number of concurrent translate calls so prefetch doesn't storm the
    // provider. On-screen (priority) words jump ahead of prefetch in the queue.
    private _acquire(priority: boolean): Promise<void> {
        if (this._active < MAX_CONCURRENT_TRANSLATIONS) {
            this._active++;
            return Promise.resolve();
        }
        return new Promise<void>((resolve) => {
            const waiter = {
                run: () => {
                    this._active++;
                    resolve();
                },
                priority,
            };
            if (priority) {
                this._waiters.unshift(waiter);
            } else {
                this._waiters.push(waiter);
            }
        });
    }

    private _release(): void {
        this._active = Math.max(0, this._active - 1);
        const next = this._waiters.shift();
        if (next) {
            next.run();
        }
    }
}
