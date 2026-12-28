import type { VideoDataSubtitleTrack as Track } from '@project/common';

export function youtubeOrigin(track: { kind?: string; vssId?: string }, url: URL) {
    const kind = track.kind ?? url.searchParams.get('kind');
    if (kind === 'asr' || track.vssId?.startsWith('a.')) return 'automatic' as const;
    if (kind && kind !== 'standard') return 'unknown' as const;
    return kind === 'standard' || track.vssId?.startsWith('.') ? ('creator' as const) : ('unknown' as const);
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
    for (const track of tracks) {
        result.push(track);
        if (typeof track.url !== 'string' || track.canTranslate === false) continue;
        for (const target of new Set(languages)) {
            if (!target || track.language?.toLowerCase() === target.toLowerCase()) continue;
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
        if (index === 0 || !primary || primary.translationOf) return '-';
        return (
            tracks.find((t) => t.translationOf === primary.id && t.translatedLanguage === track.translatedLanguage)
                ?.id ?? '-'
        );
    });
}

export function rememberedCaption(track: Track) {
    if (!track.captionSource || track.translationOf) return track.language;
    return [track.language, track.captionSource].join('@');
}
