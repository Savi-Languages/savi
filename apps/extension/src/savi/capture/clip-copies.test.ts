import { clipSession, clipWriter, isStoredClip, type Stored, type ClipNote, type Change } from './clip-notes';
import { advanceClips, type Entry } from './clip-batch';
import { clipDiff } from './clip-diff';

const note: ClipNote = {
    collection: 'Local',
    format: 'Sentence',
    text: 'Synthetic line',
    word: '朝',
    definition: 'Morning',
    tracks: ['朝', 'Morning'],
    tags: ['day'],
    fields: { Front: '朝', Back: 'Morning', Hint: 'Time' },
    start: 0,
    end: 700,
    track: 0,
};

function fixture() {
    const data = new Map<string, Stored>();
    let owner = 'one';
    let lose = false;
    const get = async (key: string) => data.get(key);
    const keys = jest.fn(async () => Array.from(data.keys()));
    const write = clipWriter(async () => owner, {
        get,
        put: async (key, value) => {
            data.set(key, value);
            if (lose) throw Error('lost');
        },
    });
    const store = { get, keys, write };
    const send = clipSession('one', 'test', async () => owner === 'one', store);
    const preview = async (input: ClipNote = note) => (await send({ op: 'preview', note: input })) as Change;
    const save = (offer: Change, target?: string, asNew = false) =>
        send({ op: 'write', ticket: offer.ticket, asNew, target });
    async function pair() {
        await save(await preview());
        const copy = await preview({ ...note, text: 'Second' });
        await save(copy, undefined, true);
        return copy.ticket;
    }
    return {
        data,
        send,
        preview,
        save,
        pair,
        keys,
        lose: () => {
            lose = true;
        },
        switchAccount: () => {
            owner = 'two';
        },
    };
}

it('never previews a remote link disguised as a captured image', async () => {
    const f = fixture();
    const submitted = { ...note, media: [{ slot: 'image', mime: 'image/png', base64: 'https://example.test/image' }] };
    await expect(f.preview(submitted as ClipNote)).rejects.toThrow();
    expect(f.data.size).toBe(0);
});

it('shows previous, changed and removed values independently of field order', () => {
    expect(
        clipDiff(note, {
            ...note,
            tracks: ['朝', 'Early'],
            tags: [],
            fields: { Back: 'Morning', Front: '新', Extra: 'Example' },
        })
    ).toEqual([
        { label: 'Tags', before: 'day', after: '' },
        { label: 'Track 2', before: 'Morning', after: 'Early' },
        { label: 'Front', before: '朝', after: '新' },
        { label: 'Custom field · Hint', before: 'Time', after: undefined },
        { label: 'Custom field · Extra', before: undefined, after: 'Example' },
    ]);
    expect(clipDiff(note, { ...note, fields: { Hint: 'Time', Back: 'Morning', Front: '朝' } })).toEqual([]);
});

it('offers an explicit choice for two matching notes and updates only the selected copy', async () => {
    const f = fixture();
    const copy = await f.pair();
    const offer = await f.preview({ ...note, text: 'Edited' });
    expect(offer.matches?.map((m) => m.note.text)).toEqual(['Synthetic line', 'Second']);
    await expect(f.save(offer)).rejects.toThrow();
    await expect(f.save(offer, 'another')).rejects.toThrow();
    expect(f.data.size).toBe(2);
    await f.save(offer, copy);
    expect([...f.data.values()].map((row) => row.note.text)).toEqual(['Synthetic line', 'Edited']);
    const next = await f.preview();
    expect(next.matches?.[1].id).toBe(copy);
    await f.save(next, copy);
    for (const [key, row] of f.data) expect(isStoredClip('one', key, row)).toBe(true);
    expect(f.data.size).toBe(2);
});

it('reopens a legacy copy and preserves review information on update', async () => {
    const f = fixture();
    const copy = await f.pair();
    const [key, saved] = [...f.data.entries()][1];
    const legacy = {
        source: saved.source,
        revision: copy,
        note: saved.note,
        schedule: { due: 1234, reviews: 9 },
        known: true,
    };
    f.data.set(key, legacy);
    const offer = await f.preview({ ...note, fields: { Front: 'New', Back: 'Meaning' } });
    expect(offer.matches?.[1]).toMatchObject({ id: copy, note: { fields: { Hint: 'Time' } } });
    await f.save(offer, copy);
    expect(f.data.get(key)).toMatchObject({ schedule: legacy.schedule, known: true, revision: offer.ticket });
    expect(f.data.get(key)?.note.fields.Hint).toBeUndefined();
});

it('only lists matching owner, source, track and timing and rechecks the owner after enumeration', async () => {
    const f = fixture();
    await f.pair();
    const [key, saved] = [...f.data.entries()][1];
    f.data.set(key.replace('"one"', '"else"'), saved);
    f.data.set(key.replace('"test"', '"other"'), { ...saved, source: 'other' });
    f.data.set(key.replace('700,0', '700,1'), { ...saved, note: { ...note, track: 1 } });
    f.data.set(key.replace('700,0', '800,0'), { ...saved, note: { ...note, end: 800 } });
    expect((await f.preview()).matches).toHaveLength(2);
    f.keys.mockImplementationOnce(async () => {
        f.switchAccount();
        return [...f.data.keys()];
    });
    await expect(f.preview()).rejects.toThrow();
});

it('will not redirect a retry to a different target after a lost reply', async () => {
    const f = fixture();
    const id = await f.pair();
    const offer = await f.preview({ ...note, text: 'updated' });
    f.lose();
    await expect(f.save(offer, id)).rejects.toThrow('lost');
    await expect(f.save(offer, 'primary')).rejects.toThrow();
    await expect(f.save(offer, undefined, true)).rejects.toThrow();
    await f.save(offer, id);
    expect(f.data.size).toBe(2);
    expect([...f.data.values()][0].note.text).toBe(note.text);
});

it('rejects stale revisions on copies without affecting the original', async () => {
    const f = fixture();
    const id = await f.pair();
    const older = await f.preview();
    await f.save(await f.preview({ ...note, text: 'newer' }), id);
    await expect(f.save(older, id)).rejects.toThrow('Preview changed');
    expect([...f.data.values()][1].note.text).toBe('newer');
});

it('leaves ambiguous rows unsaved and continues with the rest of the batch', async () => {
    const f = fixture();
    const target = await f.pair();
    const second = { ...note, start: 1000, end: 1500 };
    const rows: Entry[] = [
        { note, offer: await f.preview() },
        { note: second, offer: await f.preview(second) },
    ];
    const send = jest.fn(f.send);
    const run = () =>
        advanceClips(
            rows,
            'save',
            send,
            () => false,
            (a, b) => {
                rows[rows.indexOf(a)] = b;
            }
        );
    await run();
    expect(send).toHaveBeenCalledTimes(1);
    expect(rows[0].saved).toBeFalsy();
    expect(rows[1].saved).toBe(true);
    rows[0].target = target;
    await run();
    expect(rows[0].saved).toBe(true);
    expect(f.data.size).toBe(3);
});
