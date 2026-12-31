import { clipSession, clipWriter, isStoredClip, type Stored, type ClipNote, type Change } from './clip-notes';
import { prepareMedia, type ClipMedia } from './clip-media';
import { advanceClips } from './clip-batch';

const audio = { extension: 'wav', error: undefined, base64: jest.fn(async () => btoa('RIFF0000WAVEfmt ')) };
const image = { extension: 'png', error: undefined, base64: jest.fn(async () => btoa('\x89PNG\r\n\x1a\nSYNTHETIC')) };
const sources = { audio, image };
const note: ClipNote = {
    collection: 'Local',
    format: 'Sentence',
    text: 'Cue',
    word: '',
    definition: 'Meaning',
    tracks: [],
    tags: [],
    fields: { Front: 'Cue', Back: 'Meaning' },
    start: 0,
    end: 1000,
    track: 0,
};

beforeEach(() => jest.clearAllMocks());

it('passes only the chosen slots through the editor bridge and invalidates cancelled tickets', async () => {
    const media = await prepareMedia(sources, ['image'], 1);
    const write = jest.fn();
    const send = clipSession('user', 'episode', async () => true, { get: async () => undefined, write }, sources);
    const wire = jest.fn(send);
    let offer: Change | undefined;
    await advanceClips(
        [{ note: { ...note, media } }],
        'preview',
        wire,
        () => false,
        (_, row) => {
            offer = row.offer;
        }
    );
    expect(JSON.stringify(wire.mock.calls)).not.toContain(media[0].base64);
    expect(wire.mock.calls[0][0]).toMatchObject({ op: 'preview', attachments: ['image'] });
    expect(offer?.ticket).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
    await send({ op: 'discard' });
    await expect(send({ op: 'write', ticket: offer!.ticket, asNew: false })).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    await expect(send({ op: 'preview', note: { ...note, media } })).rejects.toThrow();
    const fresh = (await send(wire.mock.calls[0][0])) as Change;
    await send({ op: 'write', ticket: fresh.ticket, asNew: false });
    expect(write.mock.calls[0][0].next.note.media).toEqual(media);
});

it('does not read media until chosen and never invokes a failed provider', async () => {
    expect(await prepareMedia(sources, [], 2)).toEqual([]);
    expect(audio.base64).not.toHaveBeenCalled();
    expect(image.base64).not.toHaveBeenCalled();
    await expect(prepareMedia({ audio: { ...audio, error: 0 } }, ['audio'], 1)).rejects.toThrow(/unavailable/);
    expect(audio.base64).not.toHaveBeenCalled();
    const result = await prepareMedia(sources, ['image'], 1);
    expect(result).toEqual([{ slot: 'image', mime: 'image/png', base64: btoa('\x89PNG\r\n\x1a\nSYNTHETIC') }]);
    expect(audio.base64).not.toHaveBeenCalled();
});

it('rejects an expired source before or during rendering and permits an explicit text-only retry', async () => {
    const stale = {
        ...audio,
        error: undefined as number | undefined,
        base64: async () => {
            stale.error = 1;
            return audio.base64();
        },
    };
    await expect(prepareMedia({ audio: stale }, ['audio'], 1)).rejects.toThrow(/unavailable/);
    const failed = {
        ...audio,
        base64: async () => {
            throw Error('private path');
        },
    };
    await expect(prepareMedia({ audio: failed }, ['audio'], 1)).rejects.toThrow(/unavailable/);
    await expect(prepareMedia({}, ['image'], 1)).rejects.toThrow(/unavailable/);
    expect(await prepareMedia({ audio: stale }, [], 1)).toEqual([]);
});

it('rejects mislabelled, unsupported, malformed and oversized inputs plus excessive batch size', async () => {
    for (const value of ['https://example.test/a', '', btoa('<svg/>'), btoa('wrong format')]) {
        await expect(prepareMedia({ image: { ...image, base64: async () => value } }, ['image'], 1)).rejects.toThrow();
    }
    await expect(prepareMedia({ image: { ...image, extension: 'svg' } }, ['image'], 1)).rejects.toThrow();
    const big = { ...audio, base64: async () => audio.base64().then((v) => v + 'A'.repeat(3_000_000)) };
    await expect(prepareMedia({ audio: big }, ['audio'], 1)).rejects.toThrow(/size|MiB/);
    const batch = { ...audio, base64: async () => btoa('RIFF0000WAVE' + 'a'.repeat(180000)) };
    await expect(prepareMedia({ audio: batch }, ['audio'], 50)).rejects.toThrow(/fewer|batch/);
});

it('keeps permitted media through a text-only update and a lost reply, without attaching it to a separate copy', async () => {
    const rows = new Map<string, Stored>();
    let lost = true;
    const get = async (key: string) => rows.get(key);
    const write = clipWriter(async () => 'user', {
        get,
        put: async (key, value) => {
            rows.set(key, value);
            if (lost) throw Error('lost');
        },
    });
    const send = clipSession(
        'user',
        'episode',
        async () => true,
        { get, keys: async () => [...rows.keys()], write },
        sources
    );
    const media = await prepareMedia(sources, ['audio', 'image'], 1);
    const preview = async ({ media, ...candidate }: ClipNote) =>
        (await send({ op: 'preview', note: candidate, attachments: media?.map((m) => m.slot) })) as Change;
    const apply = (change: Change, asNew = false) => send({ op: 'write', ticket: change.ticket, asNew });
    const first = await preview({ ...note, media });
    expect(rows.size).toBe(0);
    const original = media[0].base64;
    media[0].base64 = 'expired';
    await expect(apply(first)).rejects.toThrow('lost');
    lost = false;
    await apply(first);
    expect(rows.size).toBe(1);
    const edited = await preview({ ...note, text: 'Updated' });
    expect(edited.matches?.[0].attachments).toEqual(['audio', 'image']);
    expect(JSON.stringify(edited)).not.toContain(original);
    await apply(edited);
    const stored = [...rows.values()][0];
    expect(stored.note.media?.[0].base64).toBe(original);
    expect(stored.note.media).toHaveLength(2);
    await apply(await preview(note), true);
    expect([...rows.values()][1].note.media).toBeUndefined();
    expect(rows.size).toBe(2);
    const replacement = await prepareMedia(
        { audio: { ...audio, base64: async () => btoa('RIFF0000WAVEchanged') } },
        ['audio'],
        1
    );
    audio.base64.mockResolvedValueOnce(replacement[0].base64);
    const choice = await preview({ ...note, media: replacement });
    await send({ op: 'write', ticket: choice.ticket, asNew: false, target: 'primary' });
    const files = [...rows.values()][0].note.media!;
    expect(files).toHaveLength(2);
    expect(files.find((m) => m.slot === 'audio')).toEqual(replacement[0]);
    expect(files.find((m) => m.slot === 'image')).toEqual(stored.note.media?.[1]);
});

it('rejects invalid attachment data at the writer boundary and in saved records', async () => {
    const bad = { ...note, media: [{ slot: 'image', mime: 'image/png', base64: btoa('invalid') }] as ClipMedia[] };
    const next = { note: bad, revision: 'invalid', source: 'episode' };
    const key = 'soak.clip.' + JSON.stringify(['user', 'episode', 'Local', 0, 1000, 0]);
    const put = jest.fn();
    const write = clipWriter(async () => 'user', { get: async () => undefined, put });
    await expect(write({ owner: 'user', separate: false, next })).rejects.toThrow();
    expect(put).not.toHaveBeenCalled();
    expect(isStoredClip('user', key, next)).toBe(false);
});
