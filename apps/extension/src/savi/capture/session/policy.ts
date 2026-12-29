import { SettingsProvider } from '@/lib/settings';
import { SerializableSubtitle } from '../../subtitles/subtitle-serializer';
import { SaviPlaybackStateResponse } from '../../messages';

export interface SaviCaptureHost {
    readonly video: HTMLMediaElement;
    readonly settings: SettingsProvider;
    currentSubtitles: () => SerializableSubtitle[];
    replay: (startMs: number) => Promise<void>;
    videoSrc: () => string;
    // asbplayer's own detected name for the loaded subtitle track, e.g.
    // "<Show> S<NN>E<NN> <Episode Title>" (films: just "<Show>"). Derived from
    // the streaming site's video metadata API, so it's the most reliable
    // source of show/title — preferred over DOM/document.title scraping.
    subtitleFileName: () => string;
    /** Language of the loaded track, scoped to this binding rather than a
     * remembered site preference. Optional for legacy/manual integrations. */
    subtitleLanguage?: () => string | undefined;
    notify: (locKey: string, replacements?: { [key: string]: string }) => void;
}

/** Delivery attempts for a segment boundary op. MV3 rejects `sendMessage`
 *  while the service worker is tearing down, and a pause op is likely to be
 *  sent at exactly that moment. */
const segmentOpSendAttempts = 3;
const segmentOpRetryDelayMs = 150;
/** How often the open segment is re-asserted to the daemon. Bounds how much
 *  audio a dropped op can cost; small enough to be a few seconds, large enough
 *  that it is not chatter. */
export const segmentReassertIntervalMs = 5_000;
/** Media time a single segment may span before it is re-anchored (`recut`).
 *
 *  Two jobs. It bounds what any UNDETECTED divergence between us and the
 *  recorder can cost — worst case one cap, instead of the rest of the episode.
 *  And it re-anchors the audio→media mapping periodically rather than
 *  extrapolating `media_start + audio_ms * rate` across a 40-minute segment.
 *
 *  Five minutes: ~9 segments on a typical episode, which is nothing for the
 *  stitcher, and small enough that a lost stretch is an annoyance rather than
 *  a hole. */
export const segmentCapMs = 5 * 60_000;

/**
 * Deliver a message, retrying transient failures.
 *
 * Exported for its own test: the controller needs a live video element and a
 * settings provider to construct, and this behaviour is worth pinning without
 * either.
 */
export const sendWithRetry = async (
    send: () => Promise<unknown>,
    attempts = segmentOpSendAttempts,
    delayMs = segmentOpRetryDelayMs,
    sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))
): Promise<boolean> => {
    for (let attempt = 0; attempt < attempts; attempt++) {
        try {
            await send();
            return true;
        } catch {
            if (attempt + 1 < attempts) {
                await sleep(delayMs * (attempt + 1));
            }
        }
    }
    return false;
};

/** What the capture-start toast should say, including WHAT the tap attached
 *  to. The daemon has always returned `sourceApp`; nothing showed it, so
 *  "recording" could not be checked without inspecting the working dir. */
export const captureStartNotice = (audio: { state?: string; reason?: string; sourceApp?: string }): string => {
    switch (audio.state) {
        case 'disabled':
            return 'Savi: capturing episode (subtitles only — audio recording is off)';
        case 'unavailable':
            return `Savi: capturing episode WITHOUT audio — ${audio.reason ?? 'audio unavailable'}`;
        default:
            return audio.sourceApp
                ? `Savi: capturing episode (audio from ${audio.sourceApp})`
                : 'Savi: capturing episode';
    }
};

/** The message to show when the daemon is DISCARDING segment ops for a session
 *  that asked to record, or `undefined` when there is nothing to say.
 *
 *  The daemon reports this state to stderr and analytics; neither is where the
 *  person watching is. `alreadyWarned` keeps it to once per session — ops go
 *  out continuously, and a toast every few seconds for the rest of an episode
 *  is worse than silence. */
export const droppedOpsWarning = (
    response: Pick<SaviPlaybackStateResponse, 'audio' | 'audioRequested'> | undefined,
    alreadyWarned: boolean
): string | undefined => {
    if (alreadyWarned || response?.audio !== 'off' || response.audioRequested !== true) {
        return undefined;
    }
    return 'Savi: audio is NOT being recorded — this episode will save subtitles only. Check the Savi desktop app.';
};
