import type { DictionaryStatisticsSentences } from '@/lib/dictionary-statistics';
import { TokenState } from '@/lib/settings/model/dictionary';
import { readStats, type StatsArgs } from './personal-stats';

type Bucket = 'known' | 'word_box' | 'new';
type IndexResponse = { buckets: Record<string, Bucket>; review: { lang: string; dueAtMs: Record<string, number> } };
export type Word = { lemma: string; bucket: Bucket; due?: number };

export async function trackIndex(...args: StatsArgs) {
    const { lang, data } = await readStats<IndexResponse>(
        (code) => '/v2/words/' + code + '/buckets?review=true',
        ...args
    );
    const dates = data?.review?.dueAtMs;
    if (
        data?.review?.lang !== lang ||
        !dates ||
        typeof dates !== 'object' ||
        Array.isArray(dates) ||
        !data.buckets ||
        typeof data.buckets !== 'object' ||
        Array.isArray(data.buckets)
    )
        throw Error('Review dates unavailable.');
    const index = new Map<string, Word>();
    for (const [lemma, bucket] of Object.entries(data.buckets)) {
        const due = Object.prototype.hasOwnProperty.call(dates, lemma) ? dates[lemma] : undefined;
        if (
            !['new', 'word_box', 'known'].includes(bucket) ||
            (due !== undefined && (!Number.isSafeInteger(due) || due < 0 || due > 8640000000000000))
        )
            throw Error('Invalid review data.');
        index.set(lemma.normalize(), { lemma, bucket, due });
    }
    return { lang, index };
}

// The dictionary stores a JSON list of possible dictionary forms. Never credit
// several words for one ambiguous token, or guess which meaning was intended.
function match(surface: string, key: string | undefined, index: Map<string, Word>) {
    const exact = index.get(surface.normalize());
    if (exact || !key) return exact;
    try {
        const forms: unknown = JSON.parse(key);
        if (Array.isArray(forms) && forms.length === 1 && typeof forms[0] === 'string')
            return index.get(forms[0].normalize());
    } catch {
        // Older snapshots can have only a surface key.
    }
}

export function trackWords(
    sentences: DictionaryStatisticsSentences,
    track: number,
    index: Map<string, Word>,
    now = new Date()
) {
    const matches = new Map<string, Word>();
    let analysed = 0;
    for (const row of Object.values(sentences)) {
        if (row.track !== track || !row.tokenization || row.tokenization.error) continue;
        for (const token of row.tokenization.tokens) {
            if (token.status === null || token.states.includes(TokenState.IGNORED)) continue;
            const surface = token.groupingKey ?? row.text.slice(token.pos[0], token.pos[1]).trim();
            if (!/\p{L}/u.test(surface)) continue;
            analysed++;
            const hit = match(surface, token.lemmasGroupingKey, index);
            if (hit) matches.set(hit.lemma, hit);
        }
    }
    const words = [...matches.values()].sort(
        (a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.lemma.localeCompare(b.lemma)
    );
    // Cumulative local dates include overdue words. Local days can skip midnight.
    const by = (days: number) => {
        const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime();
        return words.filter((word) => word.due !== undefined && word.due < end).length;
    };
    return {
        words,
        analysed,
        known: words.filter((word) => word.bucket === 'known').length,
        learning: words.filter((word) => word.bucket === 'word_box').length,
        today: by(1),
        tomorrow: by(2),
        week: by(7),
    };
}
