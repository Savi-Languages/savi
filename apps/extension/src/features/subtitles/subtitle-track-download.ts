import { ConfirmedVideoDataSubtitleTrack, SerializedSubtitleFile, VideoData } from '@/lib';

import { bufferToBase64 } from '@/lib/base64';
import { extractExtension } from '@/pages/util';
import { subtitleSourceMatchesUrl } from '@/savi/subtitles/subtitle-source';

const fetchDataForLanguageOnDemand = (
    nextSyncRequestId: () => string,
    language: string,
    episodeId?: string
): Promise<VideoData> => {
    const requestId = nextSyncRequestId();
    return new Promise((resolve, reject) => {
        const cleanup = () => {
            document.removeEventListener('asbplayer-synced-language-data', listener, false);
            window.clearTimeout(timeout);
        };
        const listener = (event: Event) => {
            const data = (event as CustomEvent).detail as VideoData;
            if (data.requestId !== requestId) {
                return;
            }
            cleanup();
            resolve(data);
        };
        const timeout = window.setTimeout(() => {
            cleanup();
            reject(new Error('Timed out fetching Netflix subtitle track'));
        }, 20000);
        document.addEventListener('asbplayer-synced-language-data', listener, false);
        let payload = { requestId, language, episodeId };
        if (typeof cloneInto === 'function') {
            payload = cloneInto(payload, document.defaultView);
        }
        document.dispatchEvent(new CustomEvent('asbplayer-get-synced-language-data', { detail: payload }));
    });
};

class StaleSubtitleResponse extends Error {}

/** Compare identities from the same namespace only. Legacy integrations may
 * omit identity; Netflix's player id is never compared with its watch URL. */
export const videoDataMatchesEpisode = (
    dataEpisodeId: string | undefined,
    currentEpisodeId: string | undefined
): boolean => dataEpisodeId === undefined || dataEpisodeId === currentEpisodeId;

interface DownloadPorts {
    syncedData(): VideoData | undefined;
    downloadGuard(): () => boolean;
    setTranslationTracks(tracks: Set<number>): void;
    subtitlesForUrl: typeof subtitlesForUrl extends (ports: infer _Ports, ...args: infer Args) => infer Result
        ? (...args: Args) => Result
        : never;
    syncSubtitles(
        files: SerializedSubtitleFile[],
        flatten: boolean,
        syncWithAsbplayerId?: string,
        language?: string,
        isCurrent?: () => boolean
    ): Promise<boolean>;
    reportError(error: string): Promise<unknown>;
}

export async function syncSubtitleTracks(
    ports: DownloadPorts,
    data: ConfirmedVideoDataSubtitleTrack[],
    syncWithAsbplayerId?: string,
    language?: string
) {
    const { episodeId, sourceUrl } = ports.syncedData() ?? {};
    const isCurrent = ports.downloadGuard();

    try {
        const subtitles: SerializedSubtitleFile[] = [];
        const translations = new Set<number>();
        let realTrackLoaded = false;

        for (const track of data) {
            const { name, extension, url, localFile } = track;
            const subtitleFiles = await ports
                .subtitlesForUrl(name, track.language, extension, url, localFile, episodeId, sourceUrl)
                .catch((error) => {
                    if (!isCurrent() || !realTrackLoaded || error instanceof StaleSubtitleResponse) throw error;
                    console.warn('[savi subtitle sync] optional subtitle track failed', (error as Error).message);
                    return undefined;
                });

            if (!isCurrent()) return false;
            if (subtitleFiles === undefined) {
                if (!realTrackLoaded) return false;
                continue;
            }
            // A failed optional download can shift subsequent file indices.
            // Tag actual translated files, never a manual file in the same slot.
            if (realTrackLoaded && !localFile && url !== '-' && subtitleFiles.length === 1) {
                const nativeLine =
                    track === data[1] && track.language !== data[0].language && (data[0].captionSource || language);
                if (track.translationOf || nativeLine) translations.add(subtitles.length);
            }
            subtitles.push(...subtitleFiles);
            if (url !== '-' && subtitleFiles.length > 0) realTrackLoaded = true;
        }

        if (!isCurrent()) return false;

        const flatten = data.some((track) => typeof track.url === 'object');
        const loaded = await ports.syncSubtitles(
            subtitles,
            flatten,
            syncWithAsbplayerId,
            language ?? data.find((track) => track.language && track.language !== '-')?.language,
            isCurrent
        );
        if (!loaded || !isCurrent()) return false;
        ports.setTranslationTracks(flatten ? new Set() : translations);
        return true;
    } catch (error) {
        if (!isCurrent() || error instanceof StaleSubtitleResponse) return false;
        if (error instanceof Error) {
            await ports.reportError(`Data Sync failed: ${error.message}`);
        }
        return false;
    }
}

interface SubtitleUrlPorts {
    nextSyncRequestId(): string;
    notify(message: string): void;
}

export async function subtitlesForUrl(
    ports: SubtitleUrlPorts,
    name: string,
    language: string | undefined,
    extension: string,
    url: string | string[],
    localFile: boolean | undefined,
    sourceEpisodeId?: string,
    sourceUrl?: string
): Promise<SerializedSubtitleFile[] | undefined> {
    if (url === '-') {
        return [
            {
                name: `${name}.${extension}`,
                base64: '',
            },
        ];
    }

    if (url === 'lazy') {
        if (language === undefined) {
            throw new Error('Unable to determine language');
        }

        const data = await fetchDataForLanguageOnDemand(ports.nextSyncRequestId, language, sourceEpisodeId);

        if (
            data.stale ||
            !videoDataMatchesEpisode(data.episodeId, sourceEpisodeId) ||
            !subtitleSourceMatchesUrl(data.sourceUrl, window.location.href) ||
            !subtitleSourceMatchesUrl(sourceUrl, window.location.href)
        ) {
            console.info('[savi subtitle sync] discarding stale lazy subtitle response');
            throw new StaleSubtitleResponse();
        }

        if (data.error) {
            throw new Error(data.error);
        }

        const lazilyFetchedUrl = data.subtitles?.find((t) => t.language === language)?.url;

        if (lazilyFetchedUrl === undefined) {
            throw new Error('Failed to fetch subtitles for specified language');
        }

        url = lazilyFetchedUrl;
    }

    if (typeof url === 'string') {
        const response = await fetch(url).finally(() => {
            if (localFile) {
                URL.revokeObjectURL(url);
            }
        });

        if (!response) {
            return undefined;
        }

        if (!response.ok) {
            throw new Error(`Subtitle Retrieval failed with Status ${response.status}/${response.statusText}...`);
        }

        return [
            {
                name: `${name}.${extension}`,
                base64: response ? bufferToBase64(await response.arrayBuffer()) : '',
            },
        ];
    }

    // `url` is an array

    const firstUri = url[0];
    const partExtension = extractExtension(firstUri, extension);
    const fileName = `${name}.${partExtension}`;
    const promises = url.map((u) => fetch(u));
    const tracks = [];
    let totalPromises = promises.length;
    let finishedPromises = 0;

    for (const p of promises) {
        const response = await p;

        if (!response.ok) {
            throw new Error(`Subtitle Retrieval failed with Status ${response.status}/${response.statusText}...`);
        }

        ++finishedPromises;
        ports.notify(`${fileName} (${Math.floor((finishedPromises / totalPromises) * 100)}%)`);

        tracks.push({
            name: fileName,
            base64: bufferToBase64(await response.arrayBuffer()),
        });
    }

    return tracks;
}
