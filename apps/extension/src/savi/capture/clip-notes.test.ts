import { clipWriter, clipSession, mapClips, type Stored, type Change, type ClipNote } from './clip-notes';
import { advanceClips, type Entry } from './clip-batch';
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
        send,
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

it('does not overwrite an unreadable record that appeared after preview', async () => {
    const { preview, write, rows } = setup();
    const first = await preview();
    const key = 'soak.clip.' + JSON.stringify(['user', 'episode', note.collection, note.start, note.end, note.track]);
    const partial = { source: 'episode', note } as Stored;
    rows.set(key, partial);
    await expect(write(first)).rejects.toThrow();
    expect(rows.get(key)).toBe(partial);
});

it('rejects a broken or unrelated existing note when checking for a match', async () => {
    const { preview, write, rows } = setup();
    await write(await preview());
    const [key, saved] = [...rows.entries()][0];
    for (const damaged of [
        { ...saved, source: 'unrelated' },
        { ...saved, revision: '' },
        { ...saved, note: { ...note, tags: 'not an array' } },
        { ...saved, note: { ...note, tracks: null } },
        { ...saved, note: { ...note, fields: {} } },
        { ...saved, note: { ...note, start: note.start + 1 } },
    ]) {
        rows.set(key, damaged as Stored);
        await expect(preview()).rejects.toThrow();
        expect(rows.get(key)).toBe(damaged);
    }
    rows.set(key, saved);
    expect(await preview()).toMatchObject({ duplicate: true, changes: [] });
});

it('rejects invalid tracks, malformed tags and non-array track text before offering a save', async () => {
    const { preview } = setup();
    await expect(preview({ ...note, track: -1 })).rejects.toThrow();
    await expect(preview({ ...note, tags: 'one' as unknown as string[] })).rejects.toThrow();
    await expect(preview({ ...note, tracks: 'two' as unknown as string[] })).rejects.toThrow();
});

it('can refresh the second same-time cue after its initial ticket goes stale', async () => {
    const { preview, write, rows } = setup();
    const second = { ...note, text: 'A second subtitle' };
    const a = await preview();
    const b = await preview(second);
    expect(a.duplicate || b.duplicate).toBe(false);
    await write(a);
    await expect(write(b)).rejects.toThrow('Preview changed');
    await expect(write(b)).rejects.toThrow('Preview changed');
    const refreshed = await preview(second);
    expect(refreshed).toMatchObject({ duplicate: true, changes: ['text'] });
    await write(refreshed, true);
    expect([...rows.values()].map((r) => r.note.text)).toEqual([note.text, second.text]);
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

it('keeps custom Front and Back values alongside the mapped sides even when labels collide', () => {
    const fields = { Front: 'Hint', Back: 'Example', 'Front (custom)': 'Audio cue', Topic: 'Greeting' };
    const [mapped] = mapClips({ ...draft, fields }, 'A', 'Sentence', false, 'Text', 'Meaning');
    expect(mapped.fields).toEqual({
        Front: 'Edited',
        Back: 'Morning',
        'Front (custom)': 'Audio cue',
        'Front (custom 2)': 'Hint',
        'Back (custom)': 'Example',
        Topic: 'Greeting',
    });
    expect(fields.Front).toBe('Hint');
});

it('captures each split row independently including edited track context and tags', () => {
    const tracks = ['edited original', 'edited translation'];
    const tags = ['one'];
    const selected = [subtitle, { ...subtitle, track: 1, text: 'two' }];
    const rows = mapClips({ ...draft, selected, tracks, tags }, 'A', 'Sentence', true, 'Text', 'Meaning');
    tracks[0] = 'later';
    rows[0].tags.push('extra');
    expect(rows.map((row) => [row.track, row.text])).toEqual([
        [0, 'one'],
        [1, 'two'],
    ]);
    expect(rows[0].tracks).toEqual(['edited original', 'edited translation']);
    expect(rows[1].tags).toEqual(['one']);
    expect(tags).toEqual(['one']);
});

it('saves the previewed values even if the input is edited while the preview is pending', async () => {
    const { preview, write, rows } = setup();
    const submitted = { ...note, tags: ['preview'], tracks: ['one'], fields: { ...note.fields } };
    const pending = preview(submitted);
    submitted.tags[0] = 'later';
    submitted.tracks[0] = 'later';
    submitted.fields.Front = 'later';
    submitted.start++;
    await write(await pending);
    expect([...rows.values()][0].note).toEqual({ ...note, tags: ['preview'], tracks: ['one'] });
});

it.each([true, false])('binds a duplicate decision to its ticket across a lost response (copy=%s)', async (copy) => {
    const { preview, write, rows, lose } = setup();
    await write(await preview());
    const duplicate = await preview({ ...note, tags: ['edited'] });
    lose();
    await expect(write(duplicate, copy)).rejects.toThrow('lost');
    await expect(write(duplicate, !copy)).rejects.toThrow('Preview again');
    expect(await write(duplicate, copy)).toBe(true);
    expect(rows.size).toBe(copy ? 2 : 1);
    expect([...rows.values()].filter((r) => r.revision === duplicate.ticket)).toHaveLength(1);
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

function batch() {
    const state = setup();
    const entries: Entry[] = [0, 1, 2].map((i) => ({
        note: { ...note, start: 100 + i, text: 'Row ' + i },
    }));
    const send = jest.fn(state.send);
    const run = (action: 'preview' | 'save' | 'refresh', stop = () => false) =>
        advanceClips(entries, action, send, stop, (before, after) => {
            entries[entries.indexOf(before)] = after;
        });
    return { ...state, send, run, entries };
}

it('refreshes only a stale middle match and leaves completed notes alone', async () => {
    const { entries, run, preview, write, rows, send } = batch();
    await run('preview');
    const old = entries[1].offer!;
    await write(await preview({ ...entries[1].note, text: 'Another tab' }));
    await run('save');
    expect(entries.map((r) => r.saved)).toEqual([true, false, true]);
    send.mockClear();
    await run('refresh');
    expect(send).toHaveBeenCalledTimes(1);
    expect(entries[1].offer).toMatchObject({ duplicate: true, changes: ['text'] });
    await expect(write(old)).rejects.toThrow('Preview again');
    expect([...rows.values()][0].note.text).toBe('Another tab');
    entries[1].asNew = true;
    await run('save');
    expect(send).toHaveBeenCalledTimes(2);
    expect(entries.every((r) => r.saved)).toBe(true);
    expect(rows.size).toBe(4);
});

it('keeps good previews around a failed row and never saves an unreviewed line', async () => {
    const { entries, run, send, rows } = batch();
    send.mockImplementationOnce(send.getMockImplementation()!).mockRejectedValueOnce(Error('Read failed'));
    await run('preview');
    expect(entries.map((r) => !!r.offer)).toEqual([true, false, true]);
    expect(entries[1].failed).toBe(true);
    await run('save');
    expect(rows.size).toBe(2);
    send.mockClear();
    await run('preview');
    expect(send).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(2);
    await run('save');
    expect(rows.size).toBe(3);
    expect(send).toHaveBeenCalledTimes(2);
});

it('resumes a paused preview and a paused save without replaying completed work', async () => {
    const { entries, run, send, rows } = batch();
    await run('preview', () => !!entries[0].offer);
    expect(send).toHaveBeenCalledTimes(1);
    await run('preview');
    expect(send).toHaveBeenCalledTimes(3);
    await run('save', () => rows.size > 0);
    expect(rows.size).toBe(1);
    await run('save');
    expect(send).toHaveBeenCalledTimes(6);
    expect(rows.size).toBe(3);
});

it('keeps the copy ticket when an acknowledgement is lost, even during a refresh', async () => {
    const { entries, run, send, rows, preview, write, lose } = batch();
    entries.splice(1);
    await write(await preview(entries[0].note));
    await run('preview');
    entries[0].asNew = true;
    lose();
    await run('save');
    expect(entries[0].failed).toBe(true);
    send.mockClear();
    await run('refresh');
    expect(send).not.toHaveBeenCalled();
    await run('save');
    expect(entries[0].saved).toBe(true);
    expect(rows.size).toBe(2);
});
