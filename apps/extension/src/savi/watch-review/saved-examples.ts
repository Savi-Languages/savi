import { readStats, type StatsArgs } from './personal-stats';

type Example = {
    id: string;
    episodeId: string;
    episodeTitle: string;
    lang: string;
    lineStartMs: number;
    lineEndMs: number;
    lineText: string;
    textTiming?: 'timed' | 'untimed';
    createdAtMs: number;
    bookmarked?: boolean;
    dismissed: boolean;
    state?: string;
    kind: string;
};

// Mirror the companion's isSaved and matchesLanguage, including legacy bookmarks.
// An explicitly bookmarked Known item can be dismissed from review.
export async function savedExamples(...args: StatsArgs) {
    const { data, owner, lang } = await readStats<{ items: Example[] }>(() => '/v2/watch-review?saved=true', ...args);
    const items = data.items
        .filter((row) => {
            const saved =
                row.bookmarked ??
                (!row.dismissed && (row.kind === 'bookmark' || row.state === 'bookmark' || row.state === 'scheduled'));
            return saved === true && row.lang.toLowerCase().split('-')[0] === lang && row.id && row.lineText.trim();
        })
        .sort((a, b) => b.createdAtMs - a.createdAtMs);
    return { owner, lang, items, signal: args[3] };
}

export function timed(row: Example) {
    return row.textTiming !== 'untimed' && !!row.episodeId && validBounds(row.lineStartMs, row.lineEndMs);
}

function validBounds(start: number, end: number) {
    return Number.isSafeInteger(start) && start >= 0 && Number.isSafeInteger(end) && end > start;
}

export type SavedPoint = { start: number; end: number; salt: string; fingerprint: string };

export function validPoint(point?: SavedPoint): point is SavedPoint {
    return (
        !!point &&
        validBounds(point.start, point.end) &&
        typeof point.salt === 'string' &&
        /^[a-f0-9]{32}$/.test(point.salt) &&
        typeof point.fingerprint === 'string' &&
        /^[a-f0-9]{64}$/.test(point.fingerprint)
    );
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

// The receiving frame must independently match the active account, episode,
// study language and exact cue. No saved text or account data travels with a seek.
export async function savedPoint(
    owner: string,
    lang: string,
    episodeId: string,
    start: number,
    end: number,
    text: string,
    salt = hex(crypto.getRandomValues(new Uint8Array(16)))
): Promise<SavedPoint> {
    const source = JSON.stringify([
        salt,
        owner,
        lang.split(/[-_]/)[0].toLowerCase(),
        episodeId,
        start,
        end,
        text.trim(),
    ]);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source));
    return { start, end, salt, fingerprint: hex(new Uint8Array(digest)) };
}

export async function currentPoint(
    report: Awaited<ReturnType<typeof savedExamples>>,
    example: Example,
    ...args: StatsArgs
) {
    const next = await savedExamples(...args);
    if (next.owner !== report.owner || next.lang !== report.lang || report.signal.aborted) return;
    const matches = next.items.filter((item) => item.id === example.id);
    const [row] = matches;
    if (
        matches.length !== 1 ||
        !timed(row) ||
        row.episodeId !== example.episodeId ||
        row.lineText !== example.lineText ||
        row.lineStartMs !== example.lineStartMs ||
        row.lineEndMs !== example.lineEndMs
    )
        return;
    return savedPoint(next.owner, next.lang, row.episodeId, row.lineStartMs, row.lineEndMs, row.lineText);
}
