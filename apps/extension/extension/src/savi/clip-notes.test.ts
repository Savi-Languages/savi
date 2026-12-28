import { clipWriter, clipSession, mapClips, type Stored, type Change, type ClipNote } from './clip-notes';
const subtitle = { start: 100, end: 1600, track: 0, text: 'one', originalStart: 100, originalEnd: 1600 };
const draft = {
    word: '朝',
    text: 'Edited',
    definition: 'Morning',
    tags: ['time'],
    fields: { Topic: 'Greeting' },
    tracks: ['a', 'b'],
    interval: [101, 1500],
    subtitle,
    selected: [subtitle, { ...subtitle, text: 'two', start: 1650, end: 2400 }],
};
const [note] = mapClips(draft, ' Sample ', 'Vocabulary', false, 'Word', 'Meaning');
it('maps edited text, tracks, custom fields and timing or splits individual cues', () => {
    expect(note).toMatchObject({
        collection: 'Sample',
        text: 'Edited',
        start: 101,
        end: 1500,
        fields: { Topic: 'Greeting', Front: '朝', Back: 'Morning' },
        tags: ['time'],
        tracks: ['a', 'b'],
    });
    expect(mapClips(draft, 'A', 'Sentence', true, 'Text', 'Meaning').map((n) => [n.start, n.fields.Front])).toEqual([
        [100, 'one'],
        [1650, 'two'],
    ]);
});
it('rejects missing fields, colliding sides, invalid times, and empty batches', () => {
    expect(() => mapClips({ ...draft, word: '' }, 'A', 'Vocabulary', false, 'Word', 'Text')).toThrow();
    expect(() => mapClips(draft, 'A', 'Sentence', false, 'Text', 'Text')).toThrow();
    expect(() => mapClips({ ...draft, interval: [0, 0] }, 'A', 'Sentence', false, 'Text', 'Meaning')).toThrow();
    expect(() => mapClips({ ...draft, selected: [] }, 'A', 'Sentence', true, 'Text', 'Meaning')).toThrow();
});
function setup() {
    let active = true;
    const rows = new Map<string, Stored>();
    let fail = false;
    const store = {
        get: async (key: string) => rows.get(key),
        put: async (key: string, value: Stored) => {
            rows.set(key, value);
            if (fail) throw Error('lost');
        },
    };
    const send = clipSession('user', 'episode', async () => active, {
        get: store.get,
        write: clipWriter(async () => 'user', store),
    });
    const preview = async (n: ClipNote = note) => (await send({ op: 'preview', note: n })) as Change;
    const write = (o: Change, asNew = false) => send({ op: 'write', ticket: o.ticket, asNew });
    return {
        rows,
        preview,
        write,
        leave: () => {
            active = false;
        },
        lose: () => {
            fail = true;
        },
    };
}
it('does not write on preview or after switching accounts or media', async () => {
    const { preview, write, rows, leave } = setup();
    const offer = await preview();
    expect(rows.size).toBe(0);
    leave();
    await expect(write(offer)).rejects.toThrow();
    expect(rows.size).toBe(0);
});
it('rejects stale matches and previews the changed fields before updating', async () => {
    const { preview, write, rows } = setup();
    const old = await preview();
    await write(await preview());
    await expect(write(old)).rejects.toThrow();
    const newer = await preview({ ...note, tags: ['new'] });
    expect(newer).toMatchObject({ duplicate: true, changes: ['tags'] });
    await write(newer);
    expect([...rows.values()].map((r) => r.note.tags)).toEqual([['new']]);
});
it('retries a failed separate copy without duplicating it', async () => {
    const { preview, write, rows, lose } = setup();
    await write(await preview());
    const dup = await preview();
    lose();
    await expect(write(dup, true)).rejects.toThrow('lost');
    expect(await write(dup, true)).toBe(true);
    expect(rows.size).toBe(2);
});

it('serializes competing edits to the same clip from separate tabs', async () => {
    const rows = new Map<string, Stored>();
    const database = {
        get: async (key: string) => rows.get(key),
        put: async (key: string, value: Stored) => {
            rows.set(key, value);
        },
    };
    const write = clipWriter(async () => 'user', database);
    const session = () => clipSession('user', 'episode', async () => true, { get: database.get, write });
    const a = session();
    const b = session();
    const preview = (await a({ op: 'preview', note })) as Change;
    await a({ op: 'write', ticket: preview.ticket, asNew: false });
    const x = (await a({ op: 'preview', note: { ...note, word: 'a' } })) as Change;
    const y = (await b({ op: 'preview', note: { ...note, word: 'b' } })) as Change;
    const results = await Promise.allSettled([
        a({ op: 'write', ticket: x.ticket, asNew: false }),
        b({ op: 'write', ticket: y.ticket, asNew: false }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(rows.size).toBe(1);
});
