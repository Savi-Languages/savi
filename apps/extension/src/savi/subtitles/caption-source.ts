import type { VideoDataSubtitleTrack as Track } from '@/lib';

export function youtubeOrigin(track: { kind?: string; vssId?: string }, url: URL) {
    // Player metadata can be incomplete even when the track URL identifies ASR.
    const kinds = [track.kind, ...url.searchParams.getAll('kind')];
    const id = typeof track.vssId === 'string' ? track.vssId : '';
    if (kinds.includes('asr') || id.startsWith('a.')) return 'automatic' as const;
    if (kinds.some((kind) => kind && kind !== 'standard')) return 'unknown' as const;
    return kinds.includes('standard') || id.startsWith('.') ? ('creator' as const) : ('unknown' as const);
}

export function captionLabel(track: Track) {
    if (!track.captionSource) return track.label;
    const origin =
        track.captionSource === 'automatic'
            ? 'Auto-generated'
            : track.captionSource === 'creator'
              ? 'Creator-provided'
              : 'Source unknown';
    if (track.translationOf)
        return `${track.translatedLanguage} · YouTube auto-translation of ${track.label} [${track.translationSourceLanguage ?? 'unknown'}] (${origin})`;
    return `${track.label} · ${origin}`;
}

export function withTranslations(tracks: Track[], languages: string[], makeId: (track: Track) => string) {
    const result: Track[] = [];
    const targets = new Map<string, string>();
    for (const language of languages) {
        const target = language.trim();
        const tag = target.toLowerCase();
        if (tag && !targets.has(tag)) targets.set(tag, target);
    }
    for (const track of tracks) {
        result.push(track);
        if (typeof track.url !== 'string' || track.canTranslate === false || track.translationOf) continue;
        for (const [tag, target] of targets) {
            if (track.language?.trim().toLowerCase() === tag) continue;
            const url = new URL(track.url);
            url.searchParams.set('tlang', target);
            const translated = {
                ...track,
                url: url.toString(),
                language: target + '_from_' + track.language,
                translationOf: track.id,
                translationSourceLanguage: track.language,
                translatedLanguage: target,
            };
            result.push({ ...translated, id: makeId(translated) });
        }
    }
    return result;
}

export function alignTranslations(tracks: Track[], ids: string[]) {
    const primary = tracks.find((t) => t.id === ids[0]);
    return ids.map((id, index) => {
        const track = tracks.find((t) => t.id === id);
        if (!track) return '-';
        if (!track.translationOf) return id;
        const target = track.translatedLanguage?.trim().toLowerCase();
        if (index === 0 || !primary || primary.translationOf || !target) return '-';
        return (
            tracks.find((t) => t.translationOf === primary.id && t.translatedLanguage?.trim().toLowerCase() === target)
                ?.id ?? '-'
        );
    });
}

export function rememberedCaption(track: Track) {
    if (!track.captionSource || track.translationOf) return track.language;
    return [track.language, track.captionSource].join('@');
}

/** The source suffix belongs to the picker, never to a captured language tag. */
export function captionLanguage(choice?: string) {
    return choice?.replace(/@(automatic|creator|unknown)$/, '');
}
