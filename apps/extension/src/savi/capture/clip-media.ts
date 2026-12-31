export type Slot = 'audio' | 'image';
export type ClipMedia = { slot: Slot; mime: string; base64: string };
type Source = { readonly error?: unknown; readonly extension: string; base64(): Promise<string> };
export type ClipSources = Partial<Record<Slot, Source>>;

type Captured = { readonly extension: string; readonly error?: unknown; readonly base64: string };
export type Captures = Partial<Record<Slot, Captured>>;

// Scope every choice to the captures opened by this controller. Selecting
// an attachment must never start a fresh recording or fetch a file link.
export function capturedSources(captures: Captures = {}): ClipSources {
    const source = (value?: Captured) => {
        if (!value) return undefined;
        const { extension, error, base64 } = value;
        return { extension, error, base64: async () => base64 };
    };
    return { audio: source(captures.audio), image: source(captures.image) };
}

const limit = 2 * 1024 * 1024;
const formats = [
    ['audio', 'wav', 'audio/wav', /^RIFF....WAVE/s],
    ['audio', 'mp3', 'audio/mpeg', /^(ID3|\xff[\xe0-\xff])/],
    ['audio', 'ogg', 'audio/ogg', /^OggS/],
    ['audio', 'm4a', 'audio/mp4', /^....ftyp/s],
    ['audio', 'webm', 'audio/webm', /^\x1a\x45\xdf\xa3/],
    ['image', 'png', 'image/png', /^\x89PNG\r\n\x1a\n/],
    ['image', 'jpg', 'image/jpeg', /^\xff\xd8\xff/],
    ['image', 'webp', 'image/webp', /^RIFF....WEBP/s],
    ['image', 'webm', 'video/webm', /^\x1a\x45\xdf\xa3/],
] as const;

const unavailable = 'Media unavailable. Reopen the clip to retry or uncheck the attachment to save text.';
const invalid = 'Unsupported or unreadable attachment. Choose a different capture or save text.';
const oversized = 'Each attachment must be 2 MiB or smaller. Shorten the clip or save text.';

export function mediaSize(base64: string) {
    return (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
}

// Accept only inline data from the editor. Never load a supplied URL or use a caller-specified content type.
export function validateMedia(media?: ClipMedia[]) {
    if (media === undefined) return;
    if (!Array.isArray(media) || media.length > 2) throw Error(invalid);
    const seen = new Set<Slot>();
    for (const item of media) {
        if (!item || seen.has(item.slot) || typeof item.base64 !== 'string' || Object.keys(item).length !== 3)
            throw Error(invalid);
        seen.add(item.slot);
        const { slot, mime, base64 } = item;
        const format = formats.find(([kind, , type]) => kind === slot && type === mime);
        if (mediaSize(base64) > limit) throw Error(oversized);
        if (!format || base64.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) throw Error(invalid);
        if (!format[3].test(atob(base64.slice(0, 24)))) throw Error(invalid);
    }
}

export async function prepareMedia(sources: ClipSources, selected: Slot[], count: number) {
    if (!Array.isArray(selected) || selected.length > 2 || selected.some((s) => s !== 'audio' && s !== 'image'))
        throw Error(invalid);
    const media: ClipMedia[] = [];
    for (const slot of selected) {
        const source = sources[slot];
        if (!source || source.error !== undefined) throw Error(unavailable);
        const ext = source.extension.toLowerCase();
        const suffix = ext === 'jpeg' ? 'jpg' : ext === 'mp4' ? 'm4a' : ext;
        const format = formats.find(([kind, extension]) => kind === slot && extension === suffix);
        if (!format) throw Error(invalid);
        let base64: string;
        try {
            base64 = await source.base64();
        } catch {
            throw Error(unavailable);
        }
        if (source.error !== undefined) throw Error(unavailable);
        media.push({ slot, mime: format[2], base64 });
        validateMedia(media);
    }
    if (count * media.reduce((sum, item) => sum + mediaSize(item.base64), 0) > 2 * limit)
        throw Error('Attachments exceed 4 MiB for this batch. Select fewer lines or save text.');
    return media;
}

export function updatedMedia(previous: ClipMedia[] = [], added: ClipMedia[] = []) {
    const combined = new Map(previous.map((item) => [item.slot, item]));
    for (const item of added) combined.set(item.slot, item);
    return combined.size ? { media: Array.from(combined.values()) } : {};
}
