// Pick the streaming player's own subtitle track that matches the learner's
// target language, so savi can auto-load it without the user opening the track
// picker (SV-8). Operates on the detected-track list the page scripts surface
// (Netflix/YouTube/etc.), so it is site-agnostic.
//
// Matching is by BCP-47 PRIMARY SUBTAG (es matches es, es-419, es-ES). Among
// the matches we prefer, in order: an exact full-tag match to the target (so a
// learner who set es-419 gets Latin-American Spanish), then a non-closed-caption
// track (CC tracks carry [sound] cues that pollute glossing), then the site's
// own ordering (usually the primary track first).

import type { VideoDataSubtitleTrack } from '@project/common';

/** A configured learning target always wins. Otherwise use trustworthy audio
 * metadata for this video only, without writing an account preference. */
export const subtitleLanguageForVideo = (target: string, audioLanguage?: string): string => {
    if (target.trim()) return target.trim();
    const candidate = audioLanguage?.trim();
    if (!candidate || ['und', 'mul', 'zxx'].includes(primarySubtag(candidate))) return '';
    try {
        Intl.getCanonicalLocales(candidate); // Validate without rewriting player aliases (e.g. iw → he).
        return candidate;
    } catch {
        return '';
    }
};

/** The BCP-47 primary subtag, lowercased (`es-419` → `es`). */
export const primarySubtag = (language: string): string => language.trim().toLowerCase().split('-')[0];

/** Netflix labels closed-caption tracks `xx-CC` (see netflix-page.ts) and their
 *  label carries `[CC]`. Either signal marks the track as closed captions. */
const isClosedCaptions = (track: VideoDataSubtitleTrack): boolean => {
    const language = (track.language ?? '').toLowerCase();
    return language.endsWith('-cc') || /\[cc\]/i.test(track.label ?? '');
};

/** A track is a real, loadable subtitle (not the "None"/empty placeholder). */
const isLoadable = (track: VideoDataSubtitleTrack): boolean => {
    const language = (track.language ?? '').trim();
    return language.length > 0 && language !== '-' && track.url !== '-';
};

/**
 * The best detected subtitle track for `targetLanguage`, or `undefined` when no
 * track shares the target's primary subtag. `targetLanguage` is a BCP-47 tag or
 * bare subtag (`es`, `ja`, `es-419`); empty/absent returns `undefined`.
 */
export const selectTrackForLanguage = (
    subtitles: VideoDataSubtitleTrack[] | undefined,
    targetLanguage: string | undefined
): VideoDataSubtitleTrack | undefined => {
    const target = (targetLanguage ?? '').trim().toLowerCase();

    if (target.length === 0 || subtitles === undefined || subtitles.length === 0) {
        return undefined;
    }

    const targetPrimary = primarySubtag(target);
    const candidates = subtitles.filter(
        (track) =>
            isLoadable(track) &&
            !track.translationOf &&
            !track.language?.includes('_from_') &&
            primarySubtag(track.language ?? '') === targetPrimary
    );

    if (candidates.length === 0) {
        return undefined;
    }

    // Stable rank: exact full-tag match first, then non-CC, then input order.
    const score = (track: VideoDataSubtitleTrack): number => {
        const exact = (track.language ?? '').toLowerCase() === target ? 2 : 0;
        const notCc = isClosedCaptions(track) ? 0 : 1;
        const creator = track.captionSource === 'creator' ? 4 : 0;
        return creator + exact + notCc;
    };

    return candidates.reduce((best, track) => (score(track) > score(best) ? track : best), candidates[0]);
};

/**
 * The track for the second (native-language) subtitle line, or `undefined` when
 * there shouldn't be one.
 *
 * Dual subtitles are the point of asbplayer's reading workflow: the target line
 * to work through, the native line to check yourself against. This picks the
 * latter with the same ranking as the target track, minus two cases that would
 * produce a useless or duplicated second line:
 *
 *   - `nativeLanguage` shares its primary subtag with the target (someone whose
 *     native language IS what they're studying) — one line, not two of the same;
 *   - the best native candidate is the very track already loaded as the target.
 *     Guarded by identity rather than by language because a site can list one
 *     track under two labels, and asbplayer would then render it twice.
 */
export const selectNativeTrack = (
    subtitles: VideoDataSubtitleTrack[] | undefined,
    nativeLanguage: string | undefined,
    targetLanguage: string | undefined,
    targetTrack: VideoDataSubtitleTrack | undefined
): VideoDataSubtitleTrack | undefined => {
    const native = (nativeLanguage ?? '').trim();

    if (native.length === 0) {
        return undefined;
    }

    if (primarySubtag(native) === primarySubtag((targetLanguage ?? '').trim())) {
        return undefined;
    }

    const track = selectTrackForLanguage(subtitles, native);

    if (track === targetTrack && track) return;
    return (
        track ??
        subtitles?.find(
            (candidate) =>
                isLoadable(candidate) &&
                !!targetTrack &&
                candidate.translationOf === targetTrack.id &&
                primarySubtag(candidate.translatedLanguage ?? '') === primarySubtag(native)
        )
    );
};

/**
 * Split a detected episode name (e.g. Netflix's `Dark S01E03 Secrets`) into an
 * OpenSubtitles search query + season/episode numbers, for the fallback search.
 * When no `SxxEyy` marker is present the whole name is the query (a film).
 */
export const parseShowQuery = (basename: string): { query: string; seasonNumber?: number; episodeNumber?: number } => {
    const name = (basename ?? '').trim();
    const match = name.match(/[sS](\d{1,2})[\s._-]*[eE](\d{1,3})/);

    if (!match || match.index === undefined) {
        return { query: name };
    }

    const query = name.slice(0, match.index).trim();
    return {
        query: query.length > 0 ? query : name,
        seasonNumber: Number(match[1]),
        episodeNumber: Number(match[2]),
    };
};
