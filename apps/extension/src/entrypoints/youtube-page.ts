import { withTranslations, youtubeOrigin } from '@/savi/subtitles/caption-source';
import { VideoData, VideoDataSubtitleTrack } from '@/lib';
import { poll, trackFromDef, trackId } from '@/pages/util';
import { decodePoToken, fetchPlayerContextForPage } from '@/services/youtube';
import { spokenLanguageFromTracks } from '@/savi/subtitles/language-gate';

declare global {
    interface Window {
        ytcfg: any;
    }
}

const inferVideoId = () => {
    const pathname = window.location.pathname;

    if (pathname) {
        const pathVideoId = /\/(shorts|embed)\/(.*)/.exec(pathname)?.[2];

        if (pathVideoId) {
            return pathVideoId;
        }
    }

    const params = new URLSearchParams(window.location.search);
    return params.get('v') ?? undefined;
};

const trackLabel = (track: any) =>
    track.name?.simpleText ||
    track.name?.runs?.[0]?.text ||
    track.displayName ||
    track.languageName ||
    track.languageCode;

const prepareTimedTextUrl = (url: URL) => {
    url.searchParams.set('fmt', 'srv3');
    url.searchParams.set('c', window.ytcfg?.get?.('INNERTUBE_CLIENT_NAME') || 'WEB');
};

const captionUrl = (track: any): URL | undefined => {
    const raw = track?.url || track?.baseUrl;
    if (typeof raw !== 'string' || !raw.trim()) return;
    try {
        const url = new URL(raw, window.location.href);
        if (url.protocol === 'https:' || url.protocol === 'http:') return url;
    } catch {
        // A partial entry must not discard other tracks from the player.
    }
};

// The player can report the new video ID before it replaces all caption
// rows. Check explicit IDs before testing readiness or inferring speech.
const tracksForVideo = (tracks: any[], videoId: string) =>
    tracks.filter((track) =>
        captionUrl(track)
            ?.searchParams.getAll('v')
            .every((id) => id === videoId)
    );

const trackToSubtitleTrack = (track: any): VideoDataSubtitleTrack | undefined => {
    const url = captionUrl(track);
    const language = typeof track?.languageCode === 'string' ? track.languageCode.trim() : '';
    if (!url || !language) return;

    prepareTimedTextUrl(url);

    const def = {
        label: trackLabel(track),
        captionSource: youtubeOrigin(track, url),
        canTranslate: track.isTranslatable !== false,
        language,
        url: url.toString(),
        extension: 'ytsrv3',
    };
    return trackFromDef(def);
};

const tracksToSubtitleTracks = (tracks: any[]): VideoDataSubtitleTrack[] =>
    tracks.flatMap((track) => {
        const subtitleTrack = trackToSubtitleTrack(track);
        return subtitleTrack === undefined ? [] : [subtitleTrack];
    });

const tracksFromPlayerAudioTrack = async (videoId: string) => {
    // YouTube's player exposes caption URLs after it has initialized the audio track. These URLs can include
    // runtime-only params such as POT that are not available in ytInitialPlayerResponse or sessionStorage.
    let info: { basename: string; subtitles: VideoDataSubtitleTrack[]; spokenLanguage?: string } | undefined;
    const ready = await poll(() => {
        const player = document.querySelector('#movie_player') as any;
        const playerVideoId = player?.getVideoData?.()?.video_id;
        const rows = player?.getAudioTrack?.()?.captionTracks;

        if ((playerVideoId === undefined || playerVideoId === videoId) && Array.isArray(rows)) {
            const tracks = tracksForVideo(rows, videoId);
            if (!tracks.some((t) => captionUrl(t)?.searchParams.has('pot'))) {
                return false;
            }

            const subtitles = tracksToSubtitleTracks(tracks);

            if (subtitles.length > 0) {
                info = {
                    basename: player?.getVideoData?.()?.title || '',
                    subtitles,
                    spokenLanguage: spokenLanguageFromTracks(tracks),
                };
                return true;
            }
        }

        return false;
    }, 5000);

    return ready ? info : undefined;
};

const androidInnerTubeTracks = async (videoId: string) => {
    if (typeof window.ytcfg?.get !== 'function') {
        return undefined;
    }

    const apiKey = window.ytcfg.get('INNERTUBE_API_KEY');

    if (!apiKey) {
        return undefined;
    }

    const response = await fetch(`https://${window.location.host}/youtubei/v1/player?key=${apiKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            context: {
                client: {
                    clientName: 'ANDROID',
                    clientVersion: '20.10.38',
                    hl: window.ytcfg.get('HL') || 'en',
                },
            },
            videoId,
        }),
    });

    if (response.status !== 200) {
        return undefined;
    }

    const payload = await response.json();
    if (payload.videoDetails?.videoId && payload.videoDetails.videoId !== videoId) return;
    const basename = payload.videoDetails?.title;

    if (!Array.isArray(payload?.captions?.playerCaptionsTracklistRenderer?.captionTracks)) {
        return { basename };
    }

    const tracks = tracksForVideo(payload.captions.playerCaptionsTracklistRenderer.captionTracks, videoId);
    const subtitles: VideoDataSubtitleTrack[] = tracksToSubtitleTracks(tracks);
    if (!subtitles.length) return { basename };
    return { basename, subtitles, spokenLanguage: spokenLanguageFromTracks(tracks) };
};

const timedTextTracksUsingPot = async (videoId: string) => {
    const pot = decodePoToken(videoId);

    if (!pot) {
        return undefined;
    }

    const playerContext = await fetchPlayerContextForPage();
    if (playerContext?.videoDetails?.videoId && playerContext.videoDetails.videoId !== videoId) return;
    const rows = playerContext?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    if (!Array.isArray(rows)) return;
    const tracks = tracksForVideo(rows, videoId);
    const tracksWithPot = tracks.flatMap((track: any) => {
        const url = captionUrl(track);
        if (!url) return [];
        url.searchParams.set('pot', pot.poToken);
        return [{ ...track, url: url.toString() }];
    });
    const subtitles = tracksToSubtitleTracks(tracksWithPot);
    const basename = playerContext.videoDetails?.title;
    return { basename, subtitles, spokenLanguage: spokenLanguageFromTracks(tracks) };
};

let generation = 0;
const publishCurrentTracks = async (targetTranslationLanguageCodes: string[], requestId?: string) => {
    const current = ++generation;
    const response: VideoData = { error: '', basename: '', subtitles: [], sourceUrl: window.location.href, requestId };
    let videoId: string | undefined;

    try {
        videoId = inferVideoId();

        if (!videoId) {
            response.error = 'Could not determine video ID';
            return;
        }

        let basename: string = '';
        let subtitles: VideoDataSubtitleTrack[] | undefined;

        // Prefer YouTube's initialized player state because it contains runtime caption URL params that
        // can be absent from static player responses and hardcoded POT caches.
        const playerAudioTrackInfo = await tracksFromPlayerAudioTrack(videoId);

        if (playerAudioTrackInfo) {
            basename = playerAudioTrackInfo.basename;
            subtitles = playerAudioTrackInfo.subtitles;
            response.spokenLanguage = playerAudioTrackInfo.spokenLanguage;
        }

        const androidInnerTubeInfo = subtitles === undefined ? await androidInnerTubeTracks(videoId) : undefined;

        if (androidInnerTubeInfo) {
            basename = androidInnerTubeInfo.basename;
            subtitles = androidInnerTubeInfo.subtitles;
            response.spokenLanguage = androidInnerTubeInfo.spokenLanguage;
        }

        if (subtitles === undefined || !basename) {
            const timedTextUsingPotInfo = await timedTextTracksUsingPot(videoId);

            if (timedTextUsingPotInfo) {
                basename = basename || timedTextUsingPotInfo?.basename;
                if (subtitles === undefined) {
                    subtitles = timedTextUsingPotInfo.subtitles;
                    response.spokenLanguage = timedTextUsingPotInfo.spokenLanguage;
                }
            }
        }

        if (subtitles !== undefined) {
            subtitles = withTranslations(subtitles, targetTranslationLanguageCodes, trackId);
        }

        response.basename = basename || document.title;
        response.subtitles = subtitles ?? [];
        return videoId;
    } catch (error) {
        console.error(error);
        if (error instanceof Error) {
            response.error = error.message;
        } else {
            response.error = String(error);
        }
    } finally {
        // Do not publish subs if the video ID changed during track extraction - e.g. likely to happen on Shorts
        if (current === generation && videoId === inferVideoId()) {
            document.dispatchEvent(
                new CustomEvent('asbplayer-synced-data', {
                    detail: response,
                })
            );
        }
    }
};

export default defineUnlistedScript(() => {
    let lastVideoIdDispatched: string | undefined;
    let targets: string[] = [];
    let requestId: string | undefined;

    document.addEventListener(
        'asbplayer-get-synced-data',
        async (e) => {
            const detail = (e as CustomEvent).detail;
            targets = detail?.targetTranslationLanguageCodes ?? [];
            requestId = detail?.requestId;
            const id = await publishCurrentTracks(targets, requestId);
            if (id && id === inferVideoId() && requestId === detail?.requestId) lastVideoIdDispatched = id;
        },
        false
    );

    let publishing = false;

    // Handle YT shorts: Publish subtitle tracks according to current video ID
    setInterval(async () => {
        if (publishing) {
            return;
        }

        try {
            publishing = true;
            const videoId = inferVideoId();
            if (lastVideoIdDispatched && videoId && lastVideoIdDispatched !== videoId) {
                const id = await publishCurrentTracks(targets, requestId);
                if (id && id === inferVideoId()) lastVideoIdDispatched = id;
            }
        } finally {
            publishing = false;
        }
    }, 500);
});
