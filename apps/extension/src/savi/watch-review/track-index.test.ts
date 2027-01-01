import { TokenState } from '@/lib/settings/model/dictionary';
import { trackIndex, trackWords, type Word } from './track-index';
import type { DictionaryStatisticsSentence } from '@/lib/dictionary-statistics';

const original = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = original;
});
const url = 'http://localhost';
const read = () =>
    trackIndex(
        url,
        async () => ({ owner: 'reader', language: 'ja-JP' }),
        async () => 'synthetic',
        new AbortController().signal
    );
function reply(body: unknown) {
    return jest.fn(async () => ({ ok: true, json: async () => body }) as Response);
}

function cue(track: number, text: string, key?: string): DictionaryStatisticsSentence {
    return {
        track,
        text,
        index: 0,
        start: 0,
        end: 1200,
        tokenization: {
            tokens: [{ pos: [0, text.length], states: [], readings: [], groupingKey: text, lemmasGroupingKey: key }],
        },
    };
}

it('excludes ignored words but keeps a separate unignored occurrence', () => {
    const ignored = cue(1, '山');
    ignored.tokenization!.tokens[0].states = [TokenState.IGNORED];
    const index = new Map<string, Word>([['山', { lemma: '山', bucket: 'known', due: 1 }]]);
    expect(trackWords([ignored, cue(1, '山')], 1, index)).toMatchObject({ known: 1, today: 1 });
    expect(trackWords([ignored], 1, index)).toMatchObject({ known: 0, today: 0 });
});

it('matches locally, deduplicates repeated and inflected words and excludes other tracks and ambiguous forms', async () => {
    const request = reply({
        buckets: { 食べる: 'word_box', 空: 'known', 道: 'known', 見る: 'new', 空く: 'known' },
        review: { lang: 'ja', dueAtMs: { 食べる: 42 } },
    });
    globalThis.fetch = request;
    const { index } = await read();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
        url + '/v2/words/ja/buckets?review=true',
        expect.objectContaining({ cache: 'no-store' })
    );
    const result = trackWords(
        {
            0: cue(1, '食べた', '["食べる"]'),
            1: cue(1, '食べる'),
            2: cue(1, '空'),
            3: cue(0, '道'),
            4: cue(1, '見た', '["見る","見た"]'),
            5: cue(1, '空いた', 'not JSON'),
            6: cue(1, 'missing'),
        },
        1,
        index
    );
    expect(result).toMatchObject({ known: 1, learning: 1, today: 1, tomorrow: 1, week: 1 });
    expect(result.words.map((word) => word.lemma)).toEqual(['食べる', '空']);
});

it.each([
    { buckets: {}, review: undefined },
    { buckets: {}, review: { lang: 'es', dueAtMs: {} } },
    { buckets: { wrong: 'guessed' }, review: { lang: 'ja', dueAtMs: {} } },
    { buckets: { word: 'known' }, review: { lang: 'ja', dueAtMs: { word: -1 } } },
    { buckets: { word: 'known' }, review: { lang: 'ja', dueAtMs: { word: 'yesterday' } } },
])('rejects incompatible review data instead of reporting zero', async (body) => {
    globalThis.fetch = reply(body);
    await expect(read()).rejects.toThrow();
});

it.each([
    [2026, 8, 6],
    [2026, 2, 8],
    [2026, 10, 1],
])('uses local calendar cutoffs for %i-%i-%i', (year, month, day) => {
    const now = new Date(year, month, day, 12);
    const start = (offset: number) => new Date(year, month, day + offset).getTime();
    const index = new Map<string, Word>();
    const rows = [start(-1), start(1) - 1, start(1), start(2) - 1, start(2), start(7) - 1, start(7), undefined].map(
        (due, i) => {
            const lemma = 'term' + i;
            index.set(lemma, { lemma, bucket: 'word_box', due });
            return cue(0, lemma);
        }
    );
    expect(trackWords(rows, 0, index, now)).toMatchObject({ known: 0, learning: 8, today: 2, tomorrow: 4, week: 6 });
});
