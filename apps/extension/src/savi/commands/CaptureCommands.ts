import {
    SaviCaptureEndedToVideoMessage,
    SaviCaptureFrameResponse,
    SaviCaptureState,
    SaviCommand,
    SaviPlaybackStateMessage,
    SaviPlaybackStateResponse,
    SaviRequestStartMessage,
    SaviStartCaptureMessage,
    SaviStartCaptureResponse,
    SaviStopCaptureResponse,
} from '../messages';
import {
    clearCaptureSession,
    getCaptureSession,
    getCaptureRetirement,
    completePlaybackSequenceRecovery,
    expireCaptureSession,
    markCaptureStopRequested,
    nextPlaybackSeq,
    resyncPlaybackSequence,
    setCaptureSession,
    CaptureSessionRecord,
    SaviCaptureAudio,
} from '../capture/capture-session';
import {
    browserHintFromUserAgent,
    captureState,
    finishCapture,
    postPlaybackState,
    postSubtitles,
    SaviDaemonConfig,
    isDaemonResponseError,
    startCapture,
} from '../capture/daemon-client';
import { captureVisibleTab } from '@/services/capture-visible-tab';
import { isStaleCaptureSession } from '../capture/capture-staleness';
import { StudyCommands } from './StudyCommands';

export abstract class CaptureCommands extends StudyCommands {
    // Capture the full visible tab as a JPEG data URL (background-only API).
    // The content script crops it to the video region and forwards the base64
    // to the daemon with the mine request.
    protected async _captureFrame(sender: Browser.runtime.MessageSender): Promise<SaviCaptureFrameResponse> {
        const tabId = sender.tab?.id;
        if (tabId === undefined) {
            return {};
        }
        try {
            const tab = await browser.tabs.get(tabId);
            if (!tab.active || !(await browser.windows.get(tab.windowId)).focused) return {};
            const dataUrl = await captureVisibleTab(tabId);
            // captureVisibleTab targets the active tab in a window, not the id.
            // Recheck to avoid returning another tab if the learner switched.
            const [active] = await browser.tabs.query({ windowId: tab.windowId, active: true });
            return active?.id === tabId ? { dataUrl } : {};
        } catch (e) {
            return {};
        }
    }

    private _captureStartChain: Promise<unknown> = Promise.resolve();

    protected _startCapture(
        message: SaviStartCaptureMessage,
        sender: Browser.runtime.MessageSender
    ): Promise<SaviStartCaptureResponse> {
        // Reserve ownership in order, including the daemon start/subtitle
        // handshake. Two callers cannot both observe an empty session.
        const run = this._captureStartChain.then(() => this._startCaptureOnce(message, sender));
        this._captureStartChain = run.catch(() => {});
        return run;
    }

    private async _startCaptureOnce(
        message: SaviStartCaptureMessage,
        sender: Browser.runtime.MessageSender
    ): Promise<SaviStartCaptureResponse> {
        const tabId = sender.tab?.id;

        if (tabId === undefined) {
            return { started: false, errorCode: 'other', errorMessage: 'no tab id for capture request' };
        }

        const config = await this._daemonConfig();

        if (!config) {
            return {
                started: false,
                errorCode: 'not-configured',
                errorMessage: 'sign in to savi (or set a daemon token) in the extension settings',
            };
        }

        const existing = await getCaptureSession();

        if (existing !== undefined) {
            if (
                existing.stopRequested ||
                (await isStaleCaptureSession(existing, message.episodeId, tabId, config, sender))
            ) {
                let notified = false;
                if (existing.stopRequested || existing.episodeId !== message.episodeId) {
                    const active = await captureState(config);
                    if (active === undefined || active.includes(existing.episodeId)) {
                        // Save and notify the confirmed old owner before handing
                        // the daemon's one capture slot to a new episode.
                        if (!(await this._finishAndNotify(config, existing))) {
                            return {
                                started: false,
                                errorCode: 'other',
                                errorMessage:
                                    'Could not finish the previous recording. Retry after the daemon reconnects.',
                            };
                        }
                        notified = true;
                    }
                }
                if (!notified) this._notifyRetiredOwner(existing);
                await clearCaptureSession(existing);
            } else {
                // One session at a time (the daemon has one tap). Say WHERE it
                // is: the bare message left no way to find the capture to stop.
                const where = existing.tabId === tabId ? 'in this tab' : 'in another tab';
                const what = existing.title ? ` (${existing.title})` : '';
                return {
                    started: false,
                    errorCode: 'already-capturing',
                    errorMessage: `a savi capture is already running ${where}${what}`,
                };
            }
        }

        if (message.episodeId.startsWith('spotify:')) {
            const audible = await browser.tabs.query({ audible: true });
            if (audible.some((tab) => tab.id !== tabId))
                return {
                    started: false,
                    errorCode: 'other',
                    errorMessage: 'Pause other audible browser tabs before recording Spotify.',
                };
        }

        const { saviAudioRecording } = await this._settings.get(['saviAudioRecording']);
        let captureId: string;
        let audio: SaviCaptureAudio;

        try {
            const result = await startCapture(config, {
                episodeId: message.episodeId,
                show: message.show,
                showId: message.showId,
                title: message.title,
                lang: message.lang,
                audio: saviAudioRecording,
                browser: browserHintFromUserAgent(navigator.userAgent),
            });
            captureId = result.captureId;
            // A pre-SV-18 daemon ignores the audio field entirely — surface
            // that as unavailable so the user knows to update.
            audio = (result.audio as SaviCaptureAudio | undefined) ?? {
                state: 'unavailable',
                reason: 'the savi daemon predates desktop audio capture — update the desktop app',
            };
            await postSubtitles(config, {
                captureId,
                content: message.subtitles,
                format: message.subtitleFormat,
            });
        } catch (e) {
            return {
                started: false,
                errorCode: 'daemon-unreachable',
                errorMessage: e instanceof Error ? e.message : String(e),
            };
        }

        const generation = crypto.randomUUID();
        await setCaptureSession({
            generation,
            tabId,
            src: message.src,
            documentId: sender.documentId,
            frameId: sender.frameId,
            captureId,
            episodeId: message.episodeId,
            title: message.title,
            // setCaptureSession carries the persisted sequence floor forward,
            // including same-daemon-capture resumes after owner retirement.
            seq: 0,
            audio,
        });
        return { started: true, captureId, generation, audio };
    }

    protected async _stopCapture(
        expectedEpisodeId?: string,
        sender?: Browser.runtime.MessageSender,
        generation?: string
    ): Promise<SaviStopCaptureResponse> {
        const session = await getCaptureSession();

        if (session === undefined) {
            return { stopped: false, alreadyStopped: true, errorMessage: 'no savi capture is running' };
        }

        if (
            (sender?.tab?.id !== undefined &&
                (session.tabId !== sender.tab.id ||
                    (session.documentId !== undefined && sender.documentId !== session.documentId) ||
                    (session.frameId !== undefined && sender.frameId !== session.frameId))) ||
            (expectedEpisodeId !== undefined && session.episodeId !== expectedEpisodeId) ||
            (generation !== undefined && session.generation !== generation)
        ) {
            return { stopped: false, errorMessage: 'Another tab owns this capture.' };
        }
        const config = await this._daemonConfig();
        if (!config) {
            // Keep the recording resumable, and remember the validated Stop
            // so a later start can finish it after credentials are restored.
            if (!(await markCaptureStopRequested(session)))
                return { stopped: false, errorMessage: 'Another recording now owns this capture.' };
            return { stopped: false, errorMessage: 'sign in to savi (or set a daemon token) to finish' };
        }

        if (!(await clearCaptureSession(session)))
            return { stopped: false, errorMessage: 'Another recording now owns this capture.' };

        // Acknowledge immediately; the finish result (stitching can take a
        // while) travels out-of-band as savi-capture-ended. The pending fetch
        // keeps the service worker alive; if the worker is killed anyway, the
        // daemon still completes the finish — only the toast is lost.
        void this._finishAndNotify(config, session);
        return { stopped: true };
    }

    private async _finishAndNotify(config: SaviDaemonConfig, session: CaptureSessionRecord): Promise<boolean> {
        let ended: SaviCaptureEndedToVideoMessage;

        try {
            const info = await finishCapture(config, session.captureId);
            ended = { command: 'savi-capture-ended', src: session.src, ok: true, info };
        } catch (e) {
            ended = {
                command: 'savi-capture-ended',
                src: session.src,
                ok: false,
                errorMessage: e instanceof Error ? e.message : String(e),
            };
        }

        const command: SaviCommand<SaviCaptureEndedToVideoMessage> = {
            sender: 'savi-extension-to-video',
            message: { ...ended, generation: session.generation },
        };
        // Delivery is best-effort; an unresponsive document must not hold
        // the capture queue after the daemon has saved the recording.
        if (session.documentId) {
            void browser.tabs.sendMessage(session.tabId, command, { documentId: session.documentId }).catch(() => {});
        } else {
            void browser.tabs.sendMessage(session.tabId, command).catch(() => {});
        }
        return ended.ok;
    }

    private _notifyRetiredOwner(session: CaptureSessionRecord, expired = false) {
        const command: SaviCommand<SaviCaptureEndedToVideoMessage> = {
            sender: 'savi-extension-to-video',
            message: {
                command: 'savi-capture-ended',
                src: session.src,
                generation: session.generation,
                reason: expired ? undefined : 'ownership-transferred',
                ok: false,
                expired,
                errorMessage: 'This tab no longer owns the recording. Use Record to start again.',
            },
        };
        void browser.tabs
            .sendMessage(session.tabId, command, session.documentId ? { documentId: session.documentId } : undefined)
            .catch(() => {});
    }

    // Playback-state relay: per-batch seq allocated (and persisted) up front,
    // batches serialized through a promise chain so HTTP ordering matches op
    // ordering, one retry for transient network failures, then drop with a
    // warning (the daemon's stitcher self-heals a lost segment-end).
    private _playbackChain: Promise<unknown> = Promise.resolve();

    private async _absentCaptureResponse(
        message: SaviPlaybackStateMessage,
        sender: Browser.runtime.MessageSender
    ): Promise<SaviPlaybackStateResponse> {
        const retired = await getCaptureRetirement();
        if (
            retired?.expired &&
            message.generation !== undefined &&
            retired.generation === message.generation &&
            retired.tabId === sender.tab?.id &&
            retired.episodeId === message.episodeId &&
            (retired.documentId === undefined || retired.documentId === sender.documentId) &&
            (retired.frameId === undefined || retired.frameId === sender.frameId)
        )
            return { ok: false, sessionGone: true };
        return { ok: false, ownerAbsent: true };
    }

    protected async _playbackState(
        message: SaviPlaybackStateMessage,
        sender: Browser.runtime.MessageSender
    ): Promise<SaviPlaybackStateResponse> {
        const tabId = sender.tab?.id;
        const run = this._playbackChain.then(async (): Promise<SaviPlaybackStateResponse> => {
            let ownerPresent = false;
            const allocated = await nextPlaybackSeq(
                (session) => {
                    ownerPresent = true;
                    return (
                        !session.stopRequested &&
                        (tabId === undefined || session.tabId === tabId) &&
                        (message.episodeId === undefined || session.episodeId === message.episodeId) &&
                        (message.generation === undefined || session.generation === message.generation) &&
                        (session.documentId === undefined || session.documentId === sender.documentId) &&
                        (session.frameId === undefined || session.frameId === sender.frameId)
                    );
                },
                message.batchId,
                message.sequenceRecovery
            );
            if (!allocated)
                return ownerPresent ? { ok: false, notOwner: true } : this._absentCaptureResponse(message, sender);

            if (allocated.superseded) return { ok: true };
            if (allocated.resync) return { ok: false, staleSeq: true, sequenceResynced: true };
            const config = await this._daemonConfig();

            if (!config) {
                return { ok: false };
            }

            const { session, seq } = allocated;
            const otherTabAudible =
                session.episodeId.startsWith('spotify:') &&
                (await browser.tabs.query({ audible: true })).some((tab) => tab.id !== tabId);
            // Preserve the recovery batch's identity. If Spotify cannot safely
            // start, wait for a fresh sample instead of posting different ops
            // with the same sequence and then acknowledging a replay.
            if (otherTabAudible && message.sequenceRecovery) return { ok: false, audio: 'off' };
            const ops = otherTabAudible ? [{ op: 'segment-end' } as const] : message.ops;
            const post = () => postPlaybackState(config, { captureId: session.captureId, seq, ops });

            const accepted = async (result: Awaited<ReturnType<typeof post>>): Promise<SaviPlaybackStateResponse> => {
                if (otherTabAudible) return { ok: false, audio: 'off' };
                if (message.sequenceRecovery && !(await completePlaybackSequenceRecovery(session, seq)))
                    return { ok: false, notOwner: true };
                return {
                    ok: true,
                    audio: result.audio,
                    audioRequested: result.audioRequested,
                    openSegment: result.openSegment,
                };
            };
            const handle = async (
                result: Awaited<ReturnType<typeof post>>,
                retried: boolean
            ): Promise<SaviPlaybackStateResponse> => {
                if (result.sessionGone) {
                    // The daemon finished this session behind our back (orphan
                    // sweep after a long idle, or a daemon restart). Drop the
                    // stale bookkeeping and tell the tab so the capture
                    // controller restarts — the new take merges with whatever
                    // was already finished.
                    const retirement = await expireCaptureSession(session);
                    if (!retirement)
                        return (await getCaptureSession())
                            ? { ok: false, notOwner: true }
                            : this._absentCaptureResponse(message, sender);
                    if (!retirement.expired) {
                        this._notifyRetiredOwner(session);
                        return { ok: false, ownerAbsent: true };
                    }
                    const command: SaviCommand<SaviCaptureEndedToVideoMessage> = {
                        sender: 'savi-extension-to-video',
                        message: {
                            command: 'savi-capture-ended',
                            src: session.src,
                            generation: session.generation,
                            ok: false,
                            expired: true,
                        },
                    };
                    browser.tabs
                        .sendMessage(
                            session.tabId,
                            command,
                            session.documentId ? { documentId: session.documentId } : undefined
                        )
                        .catch(() => {});
                    return { ok: false, sessionGone: true };
                }
                if (result.staleSeq) {
                    // Repeating this exact HTTP batch after a lost reply must
                    // not replay an end/start pair at a new sequence number.
                    const lastOp = ops.at(-1);
                    // Legacy replies have no cursor. On a retry, a reported
                    // open segment can still confirm the requested end state.
                    const desiredOpen = lastOp?.op === 'segment-start' ? lastOp.segment.segmentId : null;
                    const legacyStateMatches =
                        result.lastSeq === undefined && lastOp !== undefined && result.openSegment === desiredOpen;
                    if ((retried || allocated.replayed) && (result.lastSeq === seq || legacyStateMatches)) {
                        return accepted(result);
                    }
                    const recovery = await resyncPlaybackSequence(session, result.lastSeq);
                    if (recovery === 'not-owner') return { ok: false, notOwner: true };
                    if (recovery === 'blocked' && !(await clearCaptureSession(session)))
                        return { ok: false, notOwner: true };
                    // Do not finish: another profile may now own the same daemon
                    // capture. Its files/tap must survive our local retirement.
                    return { ok: false, staleSeq: true, sequenceResynced: recovery === 'resynced' };
                }
                if (result.ok) return accepted(result);
                return {
                    ok: false,
                    audio: result.audio,
                    audioRequested: result.audioRequested,
                    openSegment: result.openSegment,
                };
            };

            let result: Awaited<ReturnType<typeof post>>;
            let retried = false;
            try {
                result = await post();
            } catch (error) {
                if (isDaemonResponseError(error)) return { ok: false };
                try {
                    // A timeout can happen AFTER application. Repeat the same
                    // seq so the daemon cannot apply the boundaries twice.
                    retried = true;
                    result = await post();
                } catch (retryError) {
                    console.warn('savi: playback-state batch dropped', retryError);
                    return { ok: false };
                }
            }
            // Storage/retirement errors are not transport failures; never retry
            // a batch merely because processing its successful reply failed.
            return handle(result, retried);
        });
        this._playbackChain = run.catch(() => {});
        return run;
    }

    protected async _captureState(): Promise<SaviCaptureState> {
        const session = await getCaptureSession();

        if (session === undefined) {
            return { active: false };
        }

        // Reconcile with the daemon rather than reporting our record as fact.
        // It can end a capture on its own (idle sweep), and a UI that keeps
        // claiming "recording" afterwards is the visible half of the same bug
        // that made the record button and the start guard contradict each other.
        // Silence from the daemon leaves the record alone — see
        // isStaleCaptureSession for why that direction is the safe one.
        const config = await this._daemonConfig();

        if (config) {
            const active = await captureState(config);

            if (active !== undefined && !active.includes(session.episodeId)) {
                const retirement = await expireCaptureSession(session);
                if (retirement) {
                    this._notifyRetiredOwner(session, retirement.expired);
                    return { active: false };
                }
                const current = await getCaptureSession();
                return current
                    ? { active: true, episodeId: current.episodeId, title: current.title, tabId: current.tabId }
                    : { active: false };
            }
        }

        // A silent owner can be frozen or still starting. Keep its recording
        // visible; a new document's Start can recover a confirmed reload.
        return { active: true, episodeId: session.episodeId, title: session.title, tabId: session.tabId };
    }

    protected async _requestStart(message: SaviRequestStartMessage): Promise<{ requested: boolean }> {
        try {
            const command: SaviCommand<{ command: 'savi-request-start' }> = {
                sender: 'savi-extension-to-video',
                message: { command: 'savi-request-start' },
            };
            const response = await browser.tabs.sendMessage(message.tabId, command);
            return { requested: response?.requested === true };
        } catch (e) {
            return { requested: false };
        }
    }
}
