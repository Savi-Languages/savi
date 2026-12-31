import { v4 as uuidv4 } from 'uuid';
import type { SubtitleModel } from '@/lib';
import { validateMedia, updatedMedia, prepareMedia, type ClipMedia, type Slot, type ClipSources } from './clip-media';

export type Layout = 'Sentence' | 'Vocabulary';
export interface ClipNote {
    collection: string;
    format: Layout;
    word: string;
    text: string;
    definition: string;
    tracks: string[];
    tags: string[];
    fields: Record<string, string>;
    media?: ClipMedia[];
    start: number;
    end: number;
    track: number;
}
type Input = Pick<ClipNote, 'word' | 'definition' | 'tracks' | 'tags' | 'fields'> & {
    text: string;
    subtitle: SubtitleModel;
    interval?: number[];
    selected: SubtitleModel[];
};

export function mapClips(
    input: Input,
    collection: string,
    format: Layout,
    separate: boolean,
    front: 'Text' | 'Word',
    back: 'Meaning' | 'Text'
): ClipNote[] {
    if (!collection.trim() || collection.length > 60) throw Error('Enter a collection name up to 60 characters.');
    if (front === back) throw Error('Choose different fields for the front and back.');
    const rows = separate ? input.selected : [input.subtitle];
    if (!rows.length || rows.length > 50) throw Error('Select between 1 and 50 lines.');
    const fields = { ...input.fields };
    for (const side of ['Front', 'Back']) {
        if (!Object.prototype.hasOwnProperty.call(fields, side)) continue;
        let label = side + ' (custom)';
        for (let n = 2; label in fields; n++) label = side + ' (custom ' + n + ')';
        fields[label] = fields[side];
    }
    return rows.map((row) => {
        const word = input.word.trim();
        const text = separate ? row.text.trim() : input.text.trim();
        const definition = input.definition.trim();
        const [start, end] = !separate && input.interval ? input.interval : [row.start, row.end];
        if (!text || (!word && (format === 'Vocabulary' || front === 'Word')) || (back === 'Meaning' && !definition))
            throw Error('Fill in each mapped field in the clip editor or change the mapping.');
        const note = {
            collection: collection.trim(),
            format,
            word,
            text,
            definition,
            tracks: [...input.tracks],
            fields: {
                ...fields,
                Front: front === 'Text' ? text : word,
                Back: back === 'Meaning' ? definition : text,
            },
            tags: [...input.tags],
            start: Math.round(start),
            end: Math.round(end),
            track: row.track,
        };
        validate(note);
        return note;
    });
}
function validate(note: ClipNote) {
    if (
        !note ||
        !['Sentence', 'Vocabulary'].includes(note.format) ||
        !Number.isSafeInteger(note.start) ||
        !Number.isSafeInteger(note.end) ||
        !Number.isSafeInteger(note.track) ||
        note.track < 0 ||
        note.start < 0 ||
        note.end <= note.start ||
        !Array.isArray(note.tags) ||
        !Array.isArray(note.tracks) ||
        !note.fields ||
        typeof note.fields !== 'object' ||
        Array.isArray(note.fields) ||
        ![note.text, note.collection, note.fields.Front, note.fields.Back].every(
            (x) => typeof x === 'string' && x.trim()
        ) ||
        ![note.word, note.definition, ...note.tracks, ...note.tags, ...Object.values(note.fields)].every(
            (x) => typeof x === 'string'
        ) ||
        JSON.stringify({ ...note, media: undefined }).length > 64000
    )
        throw Error('Check the clip timing and text.');
    validateMedia(note.media);
}
export type Stored = { note: ClipNote; source: string; revision: string; copyId?: string };
export type Match = { id: string; note: ClipNote; revision: string; attachments?: Slot[] };

function match(id: string, stored: Stored): Match {
    const { media, ...note } = stored.note;
    return { id, note, revision: stored.revision, attachments: media?.map((file) => file.slot) };
}
export type Change = { ticket: string; duplicate: boolean; changes: string[]; id: string; matches?: Match[] };
export type Command =
    | { op: 'discard' }
    | { op: 'preview'; note: ClipNote; replace?: string; attachments?: Slot[] }
    | { op: 'write'; ticket: string; asNew: boolean; target?: string };
export interface LocalStore {
    get: (key: string) => Promise<Stored | undefined>;
    put: (key: string, value: Stored) => Promise<void>;
}

type Write = { owner: string; next: Stored; separate: boolean; expected?: string; copyId?: string };
const validCopy = (id: string) => /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id);
const clipKey = (owner: string, source: string, note: ClipNote) =>
    'soak.clip.' + JSON.stringify([owner, source, note.collection, note.start, note.end, note.track]);

export function isStoredClip(owner: string, key: string, value: unknown): value is Stored {
    if (!value || typeof value !== 'object') return false;
    const { source, revision, note, copyId } = value as Stored;
    if (typeof revision !== 'string' || !revision || typeof source !== 'string' || !source) return false;
    try {
        validate(note);
        const primary = clipKey(owner, source, note);
        if (key === primary) return copyId === undefined;
        // Older copies were stored under the first revision.
        const id = copyId ?? revision;
        return typeof id === 'string' && validCopy(id) && key === primary + '.' + id;
    } catch {
        return false;
    }
}

async function readClip(store: Pick<LocalStore, 'get'>, owner: string, key: string) {
    const value = await store.get(key);
    if (value !== undefined && !isStoredClip(owner, key, value)) throw Error('Could not read the saved clip.');
    return value;
}

// One background writer serves every tab. Compare the preview revision
// inside the queue and derive storage keys here, never from the message.
export function clipWriter(account: () => Promise<string | undefined>, store: LocalStore) {
    let tail: Promise<void> = Promise.resolve();
    return ({ owner, next, separate, expected, copyId }: Write) => {
        const write = tail.then(async () => {
            validate(next.note);
            if (!owner || !next.source || !next.revision || (await account()) !== owner)
                throw Error('Reopen the clip.');
            if (copyId !== undefined && (separate || !expected || !validCopy(copyId))) throw Error('Preview again.');
            const id = separate ? next.revision : copyId;
            if (id !== undefined && !validCopy(id)) throw Error('Preview again.');
            const key = clipKey(owner, next.source, next.note) + (id ? '.' + id : '');
            const current = await readClip(store, owner, key);
            if (current?.revision === next.revision) return;
            if (current?.revision !== (separate ? undefined : expected)) throw Error('Preview changed.');
            if ((await account()) !== owner) throw Error('Reopen the clip.');
            // Retain any local study metadata. A new copy starts without it.
            await store.put(key, {
                ...current,
                source: next.source,
                revision: next.revision,
                note: { ...next.note, ...updatedMedia(current?.note.media, next.note.media) },
                ...(id && { copyId: id }),
            });
        });
        tail = write.catch(() => {});
        return write;
    };
}

/** Only the controller holding the original clip knows the account and source. */
export function clipSession(
    owner: string,
    source: string,
    check: () => Promise<boolean>,
    store: Pick<LocalStore, 'get'> & { keys?: () => Promise<string[]>; write: (change: Write) => Promise<void> },
    sources: ClipSources = {}
) {
    const tickets = new Map<string, { targets: Map<string, string>; next: Stored; decision?: string }>();
    let generation = 0;
    return async (command: Command): Promise<Change | true> => {
        if (command.op === 'discard') {
            generation++;
            tickets.clear();
            return true;
        }
        const review = generation;
        const guard = async () => {
            if (!owner || !source || !(await check()) || review !== generation) throw Error('Reopen the clip.');
        };
        if (command.op === 'preview') {
            if (command.note.media !== undefined) throw Error('Use an editor capture.');
            validate(command.note);
            const note: ClipNote = {
                ...command.note,
                fields: { ...command.note.fields },
                tracks: [...command.note.tracks],
                tags: [...command.note.tags],
            };
            await guard();
            if (command.attachments) {
                note.media = await prepareMedia(sources, command.attachments, 1);
                await guard();
            }
            const key = clipKey(owner, source, note);
            const original = await readClip(store, owner, key);
            await guard();
            const matches: Match[] = [];
            if (original) matches.push(match('primary', original));
            const prefix = key + '.';
            const copies = ((await store.keys?.()) ?? []).filter((k) => k.startsWith(prefix)).sort();
            await guard();
            for (const candidate of copies) {
                const id = candidate.slice(prefix.length);
                if (!validCopy(id)) continue;
                const copy = await readClip(store, owner, candidate);
                await guard();
                if (copy) matches.push(match(id, copy));
            }
            const ticket = uuidv4();
            const next = { note, source, revision: ticket };
            if (command.replace) tickets.delete(command.replace);
            if (tickets.size >= 100) tickets.delete(tickets.keys().next().value!);
            tickets.set(ticket, { targets: new Map(matches.map((m) => [m.id, m.revision])), next });
            const first = matches[0];
            const changes = (Object.keys(note) as (keyof ClipNote)[]).filter(
                (k) => JSON.stringify(first?.note?.[k]) !== JSON.stringify(note[k])
            );
            return { ticket, duplicate: !!first, changes, id: first?.revision.slice(0, 8) ?? 'New', matches };
        }
        await guard();
        const offer = tickets.get(command.ticket);
        if (!offer || command.op !== 'write') throw Error('Preview again.');
        // An interrupted response can hide a successful write. Retrying a different
        // decision would let a single ticket both create a copy and replace the original.
        const separate = !!(command.asNew && offer.targets.size);
        const target = separate
            ? undefined
            : (command.target ?? (offer.targets.size === 1 ? offer.targets.keys().next().value : undefined));
        if ((!separate && offer.targets.size && !target) || (target !== undefined && !offer.targets.has(target)))
            throw Error('Select a saved note to update.');
        const decision = separate ? 'new' : (target ?? 'primary');
        if (offer.decision !== undefined && offer.decision !== decision) throw Error('Preview again.');
        offer.decision = decision;
        await store.write({
            owner,
            next: offer.next,
            separate,
            expected: target ? offer.targets.get(target) : undefined,
            copyId: target && target !== 'primary' ? target : undefined,
        });
        await guard();
        return true;
    };
}
