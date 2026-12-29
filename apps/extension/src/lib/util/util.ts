import sanitize from 'sanitize-filename';
import { SubtitleTrack } from '../model';
import { Progress } from '..';
import { arrayEquals } from './arrayEquals';
export {
    surroundingSubtitles,
    surroundingSubtitlesAroundInterval,
    mockSurroundingSubtitles,
    subtitleTimestampWithDelay,
    subtitleIntersectsTimeInterval,
    joinSubtitles,
    extractText,
} from './format/subtitles';
export {
    HAS_LETTER_REGEX,
    NEWLINES_REGEX,
    STERM_AND_NEWLINES_REGEX,
    ONLY_ASCII_LETTERS_REGEX,
    isKanaOnly,
    isKatakanaOnly,
    getKanaMoras,
    isKanaMoraPitchHigh,
    isAttachedParticlePitchHigh,
    type PitchAccentContext,
    clearPitchAccentContext,
    normalizeForSearch,
    normalizeSearchText,
    normalizedLookupTerms,
} from './format/japanese';
export { computeStyles, isNumeric, computeStyleString, hexToRgb, hex2ToPercent, percentToHex2 } from './format/styles';
export { areTokenizationsEqual, getTokenStatus, dedupeTokenStatusInfos, normalizeToken } from './format/tokens';

export { arrayEquals };

export const localizedDate = (timestamp: number) => {
    return new Date(timestamp).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
    });
};

export const MS_PER_DAY = 24 * 60 * 60 * 1000;

export function utcStartOfToday(): Date {
    const now = new Date();
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

export function humanReadableTime(timestamp: number, nearestTenth = false, fullyPadded = false): string {
    const totalSeconds = Math.floor(timestamp / 1000);
    let seconds;

    if (nearestTenth) {
        seconds = Math.round(((timestamp / 1000) % 60) * 10) / 10;
    } else {
        seconds = totalSeconds % 60;
    }

    const minutes = Math.floor(totalSeconds / 60) % 60;
    const hours = Math.floor(totalSeconds / 3600);

    if (fullyPadded) {
        let secondsStr: string;
        if (nearestTenth) {
            // For decimal seconds, pad integer part to 2 digits (e.g., 8.2 -> 08.2, 1 -> 01.0)
            const secondsParts = String(seconds).split('.');
            const integerPart = secondsParts[0];
            const decimalPart = secondsParts.length > 1 ? '.' + secondsParts[1] : '.0';
            secondsStr = integerPart.padStart(2, '0') + decimalPart;
        } else {
            secondsStr = String(seconds).padStart(2, '0');
        }
        return String(hours).padStart(2, '0') + 'h' + String(minutes).padStart(2, '0') + 'm' + secondsStr + 's';
    } else {
        if (hours > 0) {
            return hours + 'h' + String(minutes).padStart(2, '0') + 'm' + String(seconds).padStart(2, '0') + 's';
        }

        return minutes + 'm' + String(seconds).padStart(2, '0') + 's';
    }
}

export function timeDurationDisplay(
    milliseconds: number,
    totalMilliseconds: number,
    includeMilliseconds = true
): string {
    if (milliseconds < 0) {
        return timeDurationDisplay(0, totalMilliseconds, includeMilliseconds);
    }

    milliseconds = Math.round(milliseconds);
    const remainingMilliseconds = milliseconds % 1000;
    milliseconds = (milliseconds - remainingMilliseconds) / 1000;
    const seconds = milliseconds % 60;
    milliseconds = (milliseconds - seconds) / 60;
    const minutes = milliseconds % 60;

    if (totalMilliseconds >= 3600000) {
        const hours = (milliseconds - minutes) / 60;

        if (includeMilliseconds) {
            return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(remainingMilliseconds).padStart(3, '0')}`;
        }

        return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
    }

    if (includeMilliseconds) {
        return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(remainingMilliseconds).padStart(3, '0')}`;
    }

    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function getCurrentTimeString(): string {
    const now = new Date();
    return `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}-${now.getSeconds()}`;
}

export function download(blob: Blob, name: string) {
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    document.body.appendChild(a);
    a.style.display = 'none';
    a.href = url;
    a.download = sanitize(name);
    a.click();
    URL.revokeObjectURL(url);
    a.remove();
}

export function sourceString(subtitleFileName: string, timestamp: number) {
    return timestamp === 0 ? subtitleFileName : `${subtitleFileName} (${humanReadableTime(timestamp, true, true)})`;
}

export function buildSubtitleTracks(subtitles: { track: number }[], subtitleFileNames: string[]): SubtitleTrack[] {
    const trackNumbers = [...new Set(subtitles.map((s) => s.track))].sort((a, b) => a - b);
    return trackNumbers.map((trackNumber) => ({ trackNumber, fileName: subtitleFileNames[trackNumber] ?? '' }));
}

export function seekWithNudge(media: HTMLMediaElement, timestampSeconds: number) {
    media.currentTime = timestampSeconds;

    if (media.currentTime < timestampSeconds) {
        // Seeking is imprecise and may not land on the desired timestamp
        // Favor seeking slightly ahead to avoid getting stuck when seeking between subtitles
        media.currentTime = Math.min(media.duration, media.currentTime + 0.01);
    }

    return media.currentTime;
}

export async function inBatches<T>(
    items: T[],
    cb: (batch: T[]) => Promise<void>,
    options: { batchSize: number; statusUpdates?: (progress: Progress) => Promise<void> } = { batchSize: 5 }
): Promise<void> {
    const batchSize = options.batchSize > 0 ? options.batchSize : 1;
    let current = 0;
    const total = items.length;
    const startedAt = Date.now();
    for (let i = 0; i < items.length; i += batchSize) {
        const batch = items.slice(i, i + batchSize);
        await cb(batch);
        if (options.statusUpdates) {
            current += batch.length;
            await options.statusUpdates({ current, total, startedAt });
        }
    }
}

export async function fromBatches<T, R>(
    items: T[],
    cb: (batch: T[]) => Promise<R[]>,
    options: { batchSize: number; statusUpdates?: (progress: Progress) => Promise<void> } = { batchSize: 5 }
): Promise<R[]> {
    const batchSize = options.batchSize > 0 ? options.batchSize : 1;
    const results: R[] = [];
    let current = 0;
    const total = items.length;
    const startedAt = Date.now();
    for (let i = 0; i < items.length; i += batchSize) {
        const batch = items.slice(i, i + batchSize);
        const res = await cb(batch);
        for (let j = 0; j < res.length; j++) results.push(res[j]);
        if (options.statusUpdates) {
            current += batch.length;
            await options.statusUpdates({ current, total, startedAt });
        }
    }
    return results;
}

export async function mapAsync<T, R>(
    arr: T[],
    cb: (e: T) => Promise<R>,
    options: { batchSize: number; statusUpdates?: (progress: Progress) => Promise<void> } = { batchSize: 5 }
): Promise<R[]> {
    return fromBatches(arr, (batch) => Promise.all(batch.map(cb)), options);
}

export async function filterAsync<T>(
    arr: T[],
    cb: (e: T) => Promise<boolean>,
    options: { batchSize: number; statusUpdates?: (progress: Progress) => Promise<void> } = { batchSize: 5 }
): Promise<T[]> {
    const results = await mapAsync(arr, cb, options);
    return arr.filter((_, index) => results[index]);
}

export async function ensureStoragePersisted(): Promise<void> {
    if (!navigator.storage?.persist) return;
    if (await navigator.storage.persisted()) return;
    const persisted = await navigator.storage.persist();
    if (!persisted) console.warn('Storage could not be persisted, data may be cleared by the browser');
}

type Block = {
    pos: number[];
};

/**
 * Iterates over a string in "blocks" where a "block" represents a collection of substrings of the passed-in string.
 * @param str The string to iterate over.
 * @param block Function respresenting the substrings to iterate over.
 * @param callback Called when iterating over each block, and also gaps between blocks. When iterating over a gap,
 * the optional block argument is undefined.
 */
export function iterateOverStringInBlocks<T, B extends Block>(
    str: string,
    block: (str: string, blockIndex: number) => B | undefined,
    callback: (left: number, right: number, block?: B) => void
) {
    let left = 0;
    let right = 0;
    let currBlock = block(str, 0);

    if (currBlock === undefined) {
        callback(0, str.length);
        return;
    }

    for (let blockIndex = 0; right < str.length; ) {
        if (currBlock !== undefined && right === currBlock.pos[0]) {
            if (right > left) {
                callback(left, right);
            }
            callback(currBlock.pos[0], currBlock.pos[1], currBlock);
            blockIndex++;
            left = currBlock.pos[1];
            currBlock = block(str, blockIndex);
        }
        right = currBlock?.pos?.[0] ?? str.length;
    }

    if (left < right) {
        callback(left, right);
    }
}

/**
 * An async safe semaphore implementation that preserves FIFO order (within a priority group).
 * Priority levels are set with acquire(), higher numbers indicate a higher priority.
 * It uses an id for release to allow multiple releases (e.g try/finally with early releases).
 * @param options.permits The number of concurrent permits.
 * @param options.lifetimeMs Maximum lifetime of an acquire before automatic release (prevents deadlocks if callers don't call this.release()).
 */
export class AsyncSemaphore {
    private permits: number;
    private lifetimeMs?: number;
    private acquired: Set<number> = new Set();
    private timers: Map<number, ReturnType<typeof setTimeout>> = new Map();
    private waiting: Map<number, ((id: number) => void)[]> = new Map();
    private counter: number = 0;
    private getNextId = () => {
        if (this.counter === Number.MAX_SAFE_INTEGER) this.counter = 0;
        return ++this.counter;
    };

    constructor(options: { permits: number; lifetimeMs?: number }) {
        this.permits = Math.floor(options.permits);
        if (this.permits <= 0) {
            throw new Error('Permits count must be positive');
        }
        this.lifetimeMs = options.lifetimeMs;
        if (this.lifetimeMs && this.lifetimeMs <= 0) {
            throw new Error('Lifetime must be positive');
        }
    }

    private _acquire(): number {
        const id = this.getNextId();
        this.acquired.add(id);
        if (this.lifetimeMs) {
            this.timers.set(
                id,
                setTimeout(() => this.release(id), this.lifetimeMs)
            );
        }
        return id;
    }

    acquire(priority: number = 0): Promise<number> {
        return new Promise<number>((resolve) => {
            if (this.permits > 0) {
                this.permits--;
                resolve(this._acquire());
            } else {
                const queue = this.waiting.get(priority);
                if (queue) queue.push(resolve);
                else this.waiting.set(priority, [resolve]);
            }
        });
    }

    release(id: number): void {
        if (!this.acquired.has(id)) return;
        this.acquired.delete(id);
        clearTimeout(this.timers.get(id)!);
        this.timers.delete(id);

        if (this.waiting.size > 0) {
            const highestPriority = Math.max(...this.waiting.keys());
            const queue = this.waiting.get(highestPriority)!;
            queue.shift()!(this._acquire());
            if (!queue.length) this.waiting.delete(highestPriority);
        } else {
            this.permits++;
        }
    }
}
