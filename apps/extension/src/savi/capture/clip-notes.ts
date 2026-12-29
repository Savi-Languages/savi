import { v4 as uuidv4 } from 'uuid';
import type { SubtitleModel } from '@/lib';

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
        JSON.stringify(note).length > 64000
    )
        throw Error('Check the clip timing and text.');
}
export type Stored = { note: ClipNote; source: string; revision: string };
export type Change = { ticket: string; duplicate: boolean; changes: string[]; id: string };
export type Command =
    | { op: 'preview'; note: ClipNote; replace?: string }
    | { op: 'write'; ticket: string; asNew: boolean };
export interface LocalStore {
    get: (key: string) => Promise<Stored | undefined>;
    put: (key: string, value: Stored) => Promise<void>;
}

type Write = { owner: string; next: Stored; separate: boolean; expected?: string };
const clipKey = (owner: string, source: string, note: ClipNote) =>
    'soak.clip.' + JSON.stringify([owner, source, note.collection, note.start, note.end, note.track]);

export function isStoredClip(owner: string, key: string, value: unknown): value is Stored {
    if (!value || typeof value !== 'object') return false;
    const { source, revision, note } = value as Stored;
    if (typeof revision !== 'string' || !revision || typeof source !== 'string' || !source) return false;
    try {
        validate(note);
        const primary = clipKey(owner, source, note);
        return key === primary || key === primary + '.' + revision;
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
    return ({ owner, next, separate, expected }: Write) => {
        const write = tail.then(async () => {
            validate(next.note);
            if (!owner || !next.source || !next.revision || (await account()) !== owner)
                throw Error('Reopen the clip.');
            const key = clipKey(owner, next.source, next.note) + (separate ? '.' + next.revision : '');
            const current = await readClip(store, owner, key);
            if (current?.revision === next.revision) return;
            if (current?.revision !== (separate ? undefined : expected)) throw Error('Preview changed.');
            if ((await account()) !== owner) throw Error('Reopen the clip.');
            await store.put(key, next);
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
    store: Pick<LocalStore, 'get'> & { write: (change: Write) => Promise<void> }
) {
    const tickets = new Map<string, { expected?: string; next: Stored; separate?: boolean }>();
    const guard = async () => {
        if (!owner || !source || !(await check())) throw Error('Reopen the clip.');
    };
    return async (command: Command): Promise<Change | true> => {
        if (command.op === 'preview') {
            validate(command.note);
            const note = {
                ...command.note,
                fields: { ...command.note.fields },
                tracks: [...command.note.tracks],
                tags: [...command.note.tags],
            };
            await guard();
            const key = clipKey(owner, source, note);
            const original = await readClip(store, owner, key);
            await guard();
            const ticket = uuidv4();
            const next = { note, source, revision: ticket };
            if (command.replace) tickets.delete(command.replace);
            if (tickets.size >= 100) tickets.delete(tickets.keys().next().value!);
            tickets.set(ticket, { expected: original?.revision, next });
            const changes = (Object.keys(note) as (keyof ClipNote)[]).filter(
                (k) => JSON.stringify(original?.note?.[k]) !== JSON.stringify(note[k])
            );
            return { ticket, duplicate: !!original, changes, id: original?.revision.slice(0, 8) ?? 'New' };
        }
        await guard();
        const offer = tickets.get(command.ticket);
        if (!offer || command.op !== 'write') throw Error('Preview again.');
        // An interrupted response can hide a successful write. Retrying a different
        // decision would let a single ticket both create a copy and replace the original.
        const separate = !!(command.asNew && offer.expected);
        if (offer.separate !== undefined && offer.separate !== separate) throw Error('Preview again.');
        offer.separate = separate;
        await store.write({
            owner,
            next: offer.next,
            separate,
            expected: offer.expected,
        });
        await guard();
        return true;
    };
}
