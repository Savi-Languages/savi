import { noteProblem } from '../player-problems';
// Content-script side of savi capture.
//
// Owns the segment-cutting state machine and feeds it the video
// element's events (this is the only context that can sample
// video.currentTime / playbackRate at the moment an event fires).
// SV-18: audio is recorded by the DAEMON's own system tap, so segment
// boundaries travel content → background → daemon as playback-state ops;
// no tab capture, no user-gesture requirement, and auto-start actually
// records — fullscreen included.
//
// Bound by asbplayer's Binding with four one-line hooks: construct,
// subtitles-loaded, subtitles-reset, unbind. Everything else (video
// event listeners, runtime message listener) is attached and detached
// here so the upstream diff stays minimal.
import { daemonCredentials } from '../account';
import { Segmenter } from '../lookup/segmenter';
import { serializeToSrt } from '../subtitles/subtitle-serializer';
import { captureTitle } from '../watch-review/episode';
import { allowsAutomaticCapture } from './capture-context';
import { captionLanguage } from '../subtitles/caption-source';
import { NativeSubtitleHider, nativeSubtitleSelectorForHost } from '../subtitles/native-subtitle-hider';
import { SaviReplayButton } from '../playback/replay-button';
import { SaviSpeedControl } from '../playback/speed-control';
import { SaviRecordingGuard } from './recording-guard';
import { SaviCommand, SaviStartCaptureMessage, SaviStartCaptureResponse } from '../messages';
import { CaptureTransport } from './session/CaptureTransport';
import { captureStartNotice } from './session/policy';
export { type SaviCaptureHost, sendWithRetry, captureStartNotice, droppedOpsWarning } from './session/policy';

/** What the finish toast (and, when it matters, the console) should say.
 *
 *  Pure and exported so the wording is testable: "episode saved (subtitles
 *  only)" was announced for BOTH a subtitles-only session and a session that
 *  had been asked to record and recorded nothing. The second is not a save —
 *  no episode entered the library — and calling it one is how a whole watched
 *  episode went missing without anyone noticing. */
export { finishNotice } from './capture-notice';

export class SaviCaptureController extends CaptureTransport {
    private readonly _nativeSubtitleHider = new NativeSubtitleHider();
    private readonly _replayButton = new SaviReplayButton(() => this._replayCurrentLine());
    private readonly _speedControl = new SaviSpeedControl(() => this._host.video);
    // "You're not recording" guard: loud button + banner + chime + re-nag, raised
    // when a video plays but capture is off (a reload dropped it, or never started).
    private readonly _guard = new SaviRecordingGuard(this._recordButton);
    // episodeIds for which the calmer "never started" guard already showed this
    // session — so casual watching isn't nagged more than once per episode.
    private readonly _guardShownEpisodes = new Set<string>();
    private _messageListener?: (
        request: any,
        sender: Browser.runtime.MessageSender,
        sendResponse: (response?: any) => void
    ) => void;
    // The show's stable platform id ("netflix:80209013"), announced by the
    // page script when metadata loads. Display titles are localized and can
    // change with the profile language; this can't — the library groups by it,
    // falling back to the show NAME on sites without one.
    private _showId?: string;
    private _showIdListener?: EventListener;

    get active() {
        return this._active;
    }

    bind() {
        if (this._messageListener !== undefined) {
            return;
        }

        this._showIdListener = (event) => {
            const showId = (event as CustomEvent).detail?.showId;
            if (typeof showId === 'string' && showId.length > 0) {
                this._showId = showId;
            }
        };
        document.addEventListener('savi-netflix-show-id', this._showIdListener);

        this._messageListener = (request, sender, sendResponse) => {
            if (request?.sender !== 'savi-extension-to-video') {
                return;
            }

            if (request.message.command === 'savi-request-start') {
                // The record shortcut / toolbar / popup TOGGLES: pressing it again
                // STOPS. Only the binding with loaded subtitles responds.
                if (this._active) {
                    this.stop(true); // deliberate stop → clears intent (no resume nag)
                    sendResponse({ requested: true });
                    return true;
                }
                if (!this._starting && this._subtitlesForCapture().length > 0) {
                    this.start(true);
                    sendResponse({ requested: true });
                    return true;
                }
            } else if (request.message.command === 'savi-notify') {
                // Sent to the top frame only, when a start request reached no
                // frame that could act on it (see savi/request-start.ts).
                this._host.notify(request.message.text);
            } else if (request.message.command === 'savi-capture-ended') {
                // Arrives for explicit stops too (the finish result travels
                // out-of-band; see SaviStopCaptureResponse), so don't gate
                // on _active.
                if (request.message.src === this._host.videoSrc()) {
                    if (
                        (request.message.expired || request.message.reason === 'ownership-transferred') &&
                        (!this._active ||
                            (request.message.generation !== undefined &&
                                request.message.generation !== this._captureGeneration))
                    )
                        return;

                    // Delayed results for a previous take must not stop a newer
                    // recording of the same video in this document.
                    if (
                        this._active &&
                        request.message.generation !== undefined &&
                        request.message.generation !== this._captureGeneration
                    )
                        return;
                    if (request.message.expired) {
                        this._recoverExpiredCapture();
                        return;
                    }
                    if (this._active) this._deactivate();
                    if (request.message.reason === 'ownership-transferred') {
                        this._host.notify(request.message.errorMessage ?? 'Savi: recording moved to another tab.');
                        return;
                    }
                    this._notifyFinished(request.message);
                }
            }
        };
        browser.runtime.onMessage.addListener(this._messageListener);
    }

    unbind() {
        if (this._showIdListener !== undefined) {
            document.removeEventListener('savi-netflix-show-id', this._showIdListener);
            this._showIdListener = undefined;
        }
        this._nativeSubtitleHider.clear();
        this._recordButton.destroy();
        this._replayButton.destroy();
        this._speedControl.destroy();
        this._guard.destroy();

        if (this._messageListener !== undefined) {
            browser.runtime.onMessage.removeListener(this._messageListener);
            this._messageListener = undefined;
        }

        if (this._active) {
            // Best effort: the video element is going away; finish so the
            // episode-so-far reaches the daemon.
            this.stop();
        }
    }

    // Called when subtitle tracks have been loaded for the video.
    onSubtitlesLoaded() {
        // The Replay control is a playback aid, independent of capture — surface
        // it whenever there are subtitles to replay.
        this._replayButton.show();
        // Auto-capture controls automatic starts, not access to manual
        // recording. Show synchronously so a delayed settings read cannot
        // recreate this control after subtitle reset or unbind.
        this._recordButton.show();
        this._host.settings
            .get(['saviCaptureEnabled', 'saviHideNativeSubtitles', 'saviDaemonUrl'])
            .then(({ saviCaptureEnabled, saviHideNativeSubtitles }) => {
                // Hiding the site's own subtitles is independent of capture:
                // run it first and regardless of whether auto-capture is on.
                if (saviHideNativeSubtitles) {
                    const host = this._hostname();
                    const selector = nativeSubtitleSelectorForHost(host);

                    if (selector !== undefined) {
                        this._nativeSubtitleHider.apply(selector);
                    }
                }

                if (saviCaptureEnabled) {
                    // Keep the speed selector's existing auto-capture setting.
                    // This is the ONLY speed picker — MobileVideoOverlay used to
                    // render its own identical row, which showed up as a second
                    // panel over the video whenever capture was enabled.
                    this._speedControl.show();
                    const { episodeId } = this._pageMetadata();
                    // No stable id yet (Netflix mid-navigation) — the next
                    // heartbeat will have one. Starting now would mint a
                    // throwaway id and split the episode's takes in two.
                    if (
                        episodeId !== undefined &&
                        allowsAutomaticCapture() &&
                        !this._active &&
                        !this._starting &&
                        !this._deliberatelyStopped.has(episodeId)
                    ) {
                        this.start(false);
                    }
                } else {
                    this._speedControl.hide();
                }
            });
    }

    private _hostname(): string {
        try {
            return new URL(this._safeLocationHref()).host;
        } catch (e) {
            return '';
        }
    }

    /** Replay the current subtitle line: seek to its start and play (asbplayer's
     *  S key, as a clickable control). The current line is the cue whose window
     *  holds the playhead — or, when auto-pause has stopped just past a line, the
     *  most recent cue that has started. */
    private _replayCurrentLine() {
        const video = this._host.video;
        const t = video.currentTime * 1000;
        const all = this._host.currentSubtitles();
        const onTrack0 = all.filter((s) => s.track === 0);
        const subs = onTrack0.length > 0 ? onTrack0 : all;
        const current =
            [...subs].reverse().find((s) => s.start <= t && t < s.end) ?? [...subs].reverse().find((s) => s.start <= t);
        if (!current) {
            return;
        }
        return this._host.replay(current.start).catch(() => {
            this._host.notify('Could not replay this line; please try again');
        });
    }

    // Called when subtitles are reset (e.g. SPA navigation to the next
    // episode). Finishes the in-flight capture; a new one auto-starts
    // when the next episode's subtitles load.
    onSubtitlesReset() {
        this._nativeSubtitleHider.clear();
        this._recordButton.hide();
        this._replayButton.hide();
        this._speedControl.hide();
        // A next-episode reset is not a deliberate stop — keep intent so the new
        // episode can prompt — but drop the visible guard; it re-evaluates on the
        // next episode's auto-start.
        this._guard.clear();

        if (this._active) {
            this.stop();
        }
    }

    async start(manuallyRequested: boolean) {
        if (this._active || this._starting) {
            return;
        }

        this._starting = true;

        try {
            const { saviDaemonUrl, saviDaemonToken, streamingLastLanguagesSynced, saviRecordingGuard } =
                await this._host.settings.get([
                    'saviDaemonUrl',
                    'saviDaemonToken',
                    'streamingLastLanguagesSynced',
                    'saviRecordingGuard',
                ]);

            // The LAN token opens the daemon; the account JWT covers a setup
            // that never configured one (the JWT doubles as the bearer then).
            if (!saviDaemonUrl.trim() || !(await daemonCredentials(saviDaemonToken)).bearer) {
                noteProblem('connection');
                this._host.notify('Savi: sign in (or set a daemon token) in the extension settings');
                return;
            }

            const subtitles = this._subtitlesForCapture();

            if (subtitles.length === 0) {
                if (manuallyRequested) {
                    noteProblem('subtitles');
                    this._host.notify('Savi: no subtitle track loaded to capture');
                }
                return;
            }

            const video = this._host.video;
            const { episodeId, show, title } = this._pageMetadata();
            if (episodeId === undefined) {
                // The page has no stable platform id yet. Refusing is the
                // whole fix: the daemon keys its episode store on this id, so
                // capturing under a made-up one produces a SECOND store for an
                // episode that already has one — a duplicate library row with
                // its own line count, and takes that never stitch together.
                this._host.notify('Savi: waiting for the episode to load');
                return;
            }
            const lang =
                this._host.subtitleLanguage?.() ??
                captionLanguage((streamingLastLanguagesSynced[window.location.host] ?? []).find((l) => l && l !== '-'));

            const command: SaviCommand<SaviStartCaptureMessage> = {
                sender: 'savi-video',
                message: {
                    command: 'savi-start-capture',
                    episodeId,
                    show,
                    showId: this._showId ?? this._youtubeShowId(),
                    title: captureTitle(this._safeLocationHref(), title),
                    lang,
                    subtitles: serializeToSrt(subtitles),
                    subtitleFormat: 'srt',
                    src: this._host.videoSrc(),
                    manuallyRequested,
                },
            };
            const response = (await browser.runtime.sendMessage(command)) as SaviStartCaptureResponse;

            if (response?.started) {
                // The session is live now — only now does segmenting begin,
                // so the first segment's media-time stamp is sampled fresh
                // rather than aging across the start round trip.
                const segmenter = new Segmenter();
                this._segmenter = segmenter;
                this._active = true;
                this._captureEpisodeId = episodeId;
                this._captureGeneration = response.generation;
                this._nextPlaybackBatch = 0;
                this._warnedDroppedOps = false;
                this._notifiedUnsupportedRate = undefined;
                this._attachVideoListeners();
                this._sendSegmentOps(
                    this._opsFromOutputs(segmenter.begin(video.currentTime * 1000, video.playbackRate, video.paused))
                );
                this._guard.clear(); // capturing now — drop any "not recording" guard

                // SV-18: the daemon reports whether ITS tap is recording audio.
                const audioState = response.audio?.state ?? 'legacy';
                if (audioState === 'recording' || audioState === 'legacy') {
                    this._host.notify(captureStartNotice(response.audio ?? { state: audioState }));
                    this._recordButton.setState('recording');
                } else {
                    // disabled / unavailable — the session still captures
                    // subtitles (transcript-only finish + word encounters).
                    this._host.notify(captureStartNotice(response.audio ?? { state: audioState }));
                    this._recordButton.setState('recording');
                    if (audioState === 'unavailable') {
                        this._recordButton.flashHint('No audio — check the savi desktop app');
                    }
                }
            } else {
                if (manuallyRequested) {
                    noteProblem('capture');
                    this._host.notify('Soak capture failed. Check recording status before retrying.');
                } else if (saviRecordingGuard && !this._guardShownEpisodes.has(episodeId)) {
                    // A silently-failing auto-start (daemon down, signed out):
                    // nudge once per episode instead of toasting every reload.
                    this._guardShownEpisodes.add(episodeId);
                    this._guard.activate('never-started');
                }
            }
        } catch (e) {
            console.error('savi: failed to start capture', e);
            noteProblem('capture');
            this._host.notify('Soak capture failed. Check recording status before retrying.');
        } finally {
            this._starting = false;
        }
    }
}
