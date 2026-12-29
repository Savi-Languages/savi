import { clipWriter, type Stored } from './capture/clip-notes';
import { studySubtitle } from './watch-review/video-study-service';
import { watchInterestConfig, queueWatchInterest, setImmersionMode } from './watch-review/watch-interest-service';
import { prepareTargets, queueTargetFeedback, queueTargetMines, drainTargetMines } from './watch-review/target-service';
import { defaultSettings } from '@/lib/settings';
import { CommandHandler } from '@/handlers/command-handler';
import {
    SaviCaptureFrameResponse,
    SaviGlossLineMessage,
    SaviGlossLineResponse,
    SaviGlossTranslateMessage,
    SaviSubtitleTranslateMessage,
    SaviGlossTranslateResponse,
    SaviWarmProjectionsMessage,
    SaviWarmProjectionsResponse,
    SaviWordBucketsMessage,
    SaviWordBucketsResponse,
    SaviWordProficiencyMessage,
    SaviWordProficiencyResponse,
    SaviDictMessage,
    SaviEpisodeTranscriptMessage,
    SaviEpisodeTranscriptResponse,
    SaviMineLineMessage,
    SaviMineLineResponse,
    SaviOpenSubtitlesFetchMessage,
    SaviOpenSubtitlesFetchResponse,
    SaviOpenSubtitlesSearchMessage,
    SaviOpenSubtitlesSearchResponse,
    SaviOpenSubtitlesDownloadMessage,
    SaviOpenSubtitlesDownloadResponse,
    SaviPlaybackStateMessage,
    SaviPlaybackStateResponse,
    SaviRequestStartMessage,
    SaviSegmentLineMessage,
    SaviExplainWordMessage,
    SaviKanjiMessage,
    SaviStartCaptureMessage,
    SaviStartCaptureResponse,
    SaviTokenizeMessage,
    SaviWatchedLineMessage,
    SaviWatchedLineResponse,
    SaviEngagementSessionMessage,
} from './messages';
import { storedAccount } from './account';
import { DEFAULT_GLOSS_THRESHOLD } from './cloud-client';
import {
    mineLine,
    normalizedBaseUrl,
    postEpisodeTranscript,
    postWatchedLine,
    postEngagementSession,
    isDaemonResponseError,
} from './capture/daemon-client';
import { CaptureCommands } from './commands/CaptureCommands';
export { finishCaptureForClosedTab } from './commands/finish';

const writeClip = clipWriter(async () => (await storedAccount())?.userId, {
    get: async (key) => (await browser.storage.local.get(key))[key] as Stored | undefined,
    put: async (key, value) => browser.storage.local.set({ [key]: value }),
});

export default class SaviCommandHandler extends CaptureCommands implements CommandHandler {
    get sender() {
        return ['savi-video', 'savi-popup'];
    }

    get command() {
        return null;
    }

    handle(command: any, sender: Browser.runtime.MessageSender, sendResponse: (response?: any) => void) {
        switch (command.message.command) {
            case 'savi-write-clip':
                if (command.sender !== 'savi-video' || !sender.tab || !command.message.change) return false;
                writeClip(command.message.change)
                    .then(() => sendResponse({ ok: true }))
                    .catch(() => sendResponse({ ok: false }));
                return true;
            case 'savi-set-immersion-mode':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) => setImmersionMode(saviCloudUrl, command.message.mode))
                    .then(sendResponse)
                    .catch(() => sendResponse({ ok: false }));
                return true;
            case 'savi-study-subtitle': {
                const tabId = sender.tab?.id;
                if (command.sender !== 'savi-video' || tabId === undefined) return false;
                const current = async () => {
                    const message = {
                        sender: 'savi-extension-to-video',
                        message: { command: 'savi-confirm-study', actionId: command.message.actionId },
                    };
                    const frame = sender.documentId ? { documentId: sender.documentId } : { frameId: sender.frameId };
                    const confirmed = await browser.tabs.sendMessage(tabId, message, frame).catch(() => false);
                    return confirmed === true;
                };
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) => studySubtitle(saviCloudUrl, command.message, current))
                    .then(sendResponse)
                    .catch(() => sendResponse('offline'));
                return true;
            }
            case 'savi-watch-interest-config':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) => watchInterestConfig(saviCloudUrl))
                    .then(sendResponse)
                    .catch(() => sendResponse({ enabled: false }));
                return true;
            case 'savi-save-watch-interest':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) =>
                        queueWatchInterest(saviCloudUrl, command.message.account, command.message.item)
                    )
                    .then(sendResponse)
                    .catch(() => sendResponse({ ok: false }));
                return true;
            case 'savi-mine-targets':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) =>
                        queueTargetMines(saviCloudUrl, command.message.account, command.message.mines)
                    )
                    .then(() => {
                        sendResponse({ ok: true });
                        void this.drainTargetMines().catch(() => {});
                    })
                    .catch(() => sendResponse({ ok: false }));
                return true;
            case 'savi-episode-targets':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) => prepareTargets(saviCloudUrl, command.message))
                    .then(sendResponse)
                    // `null` is reserved for a title that was definitively not
                    // resolved. Transport/auth/server failures must keep their
                    // retry semantics in the content-side controller.
                    .catch(() => sendResponse({ unavailable: true }));
                return true;
            case 'savi-target-feedback':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) =>
                        queueTargetFeedback(saviCloudUrl, command.message.account, command.message.actions)
                    )
                    .then(() => sendResponse({ ok: true }))
                    .catch(() => sendResponse({ ok: false }));
                return true;

            case 'savi-start-capture':
                this._startCapture(command.message as SaviStartCaptureMessage, sender)
                    .then(sendResponse)
                    .catch((e) => {
                        console.error('savi: start capture failed', e);
                        sendResponse({
                            started: false,
                            errorCode: 'other',
                            errorMessage: e instanceof Error ? e.message : String(e),
                        } as SaviStartCaptureResponse);
                    });
                return true;
            case 'savi-stop-capture':
                this._stopCapture(command.message.episodeId, sender, command.message.generation).then(sendResponse);
                return true;
            case 'savi-playback-state':
                this._playbackState(command.message as SaviPlaybackStateMessage, sender)
                    .then(sendResponse)
                    .catch(() => sendResponse({ ok: false } as SaviPlaybackStateResponse));
                return true;
            case 'savi-capture-state':
                this._captureState().then(sendResponse);
                return true;
            case 'savi-request-start':
                this._requestStart(command.message as SaviRequestStartMessage).then(sendResponse);
                return true;
            case 'savi-tokenize':
                this._tokenize(command.message as SaviTokenizeMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ tokens: [] }));
                return true;
            case 'savi-segment-line':
                this._segment(command.message as SaviSegmentLineMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ ai: false, tokens: [] }));
                return true;
            case 'savi-explain-word':
                this._explain(command.message as SaviExplainWordMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ explanation: null }));
                return true;
            case 'savi-kanji':
                this._kanji(command.message as SaviKanjiMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ kanji: [] }));
                return true;
            case 'savi-dict':
                this._lookupDict(command.message as SaviDictMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ entries: [], kanji: [] }));
                return true;
            case 'savi-episode-transcript':
                this._storeEpisodeTranscript(command.message as SaviEpisodeTranscriptMessage).then(sendResponse);
                return true;
            case 'savi-watched-line':
                this._watchedLine(command.message as SaviWatchedLineMessage).then(sendResponse);
                return true;
            case 'savi-engagement-session':
                this._engagementSession(command.message as SaviEngagementSessionMessage).then(sendResponse);
                return true;
            case 'savi-mine-line':
                this._mineLine(command.message as SaviMineLineMessage)
                    .then(sendResponse)
                    .catch((e) =>
                        sendResponse({
                            ok: false,
                            errorMessage: e instanceof Error ? e.message : String(e),
                        } as SaviMineLineResponse)
                    );
                return true;
            case 'savi-capture-frame':
                this._captureFrame(sender)
                    .then(sendResponse)
                    .catch(() => sendResponse({} as SaviCaptureFrameResponse));
                return true;
            case 'savi-opensubtitles-fetch':
                this._fetchOpenSubtitles(command.message as SaviOpenSubtitlesFetchMessage)
                    .then(sendResponse)
                    .catch((e) =>
                        sendResponse({
                            ok: false,
                            errorMessage: e instanceof Error ? e.message : String(e),
                        } as SaviOpenSubtitlesFetchResponse)
                    );
                return true;
            case 'savi-opensubtitles-search':
                this._searchOpenSubtitles(command.message as SaviOpenSubtitlesSearchMessage)
                    .then(sendResponse)
                    .catch((e) =>
                        sendResponse({
                            ok: false,
                            errorMessage: e instanceof Error ? e.message : String(e),
                        } as SaviOpenSubtitlesSearchResponse)
                    );
                return true;
            case 'savi-opensubtitles-download':
                this._downloadOpenSubtitle(command.message as SaviOpenSubtitlesDownloadMessage)
                    .then(sendResponse)
                    .catch((e) =>
                        sendResponse({
                            ok: false,
                            errorMessage: e instanceof Error ? e.message : String(e),
                        } as SaviOpenSubtitlesDownloadResponse)
                    );
                return true;
            case 'savi-roaming-settings':
                this._roamingSettings()
                    .then(sendResponse)
                    .catch(() => sendResponse(undefined));
                return true;
            case 'savi-muted-sites-changed':
                this._pushMutedSites()
                    .then(() => sendResponse({ ok: true }))
                    .catch(() => sendResponse({ ok: false }));
                return true;
            case 'savi-gloss-line':
                this._glossLine(command.message as SaviGlossLineMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({} as SaviGlossLineResponse));
                return true;
            case 'savi-gloss-translate':
                this._glossTranslate(command.message as SaviGlossTranslateMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({} as SaviGlossTranslateResponse));
                return true;
            case 'savi-subtitle-translate':
                this._subtitleTranslate(command.message as SaviSubtitleTranslateMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({} as SaviGlossTranslateResponse));
                return true;
            case 'savi-word-proficiency':
                this._wordProficiency(command.message as SaviWordProficiencyMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ threshold: DEFAULT_GLOSS_THRESHOLD } as SaviWordProficiencyResponse));
                return true;
            case 'savi-word-buckets':
                this._wordBuckets(command.message as SaviWordBucketsMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({ buckets: {} } as SaviWordBucketsResponse));
                return true;
            case 'savi-warm-projections':
                this._warmProjections(command.message as SaviWarmProjectionsMessage)
                    .then(sendResponse)
                    .catch(() => sendResponse({} as SaviWarmProjectionsResponse));
                return true;
        }

        return false;
    }

    // The credential split: the LAN token is the bearer (capability), the
    // account JWT rides X-Savi-Account (identity). Resolved per request —
    // JWTs expire ~hourly.
    async drainTargetMines(): Promise<void> {
        const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
        return drainTargetMines(saviCloudUrl, () => this._daemonConfig());
    }

    private async _storeEpisodeTranscript(
        message: SaviEpisodeTranscriptMessage
    ): Promise<SaviEpisodeTranscriptResponse> {
        const config = await this._daemonConfig();
        if (!config) {
            return { ok: false };
        }
        try {
            await postEpisodeTranscript(config, {
                episodeId: message.episodeId,
                content: message.subtitles,
                format: message.subtitleFormat,
            });
            return { ok: true };
        } catch (e) {
            // Best-effort — without it the card just falls back to the scene window.
            return { ok: false };
        }
    }

    private async _watchedLine(message: SaviWatchedLineMessage): Promise<SaviWatchedLineResponse> {
        const config = await this._daemonConfig();
        if (!config) {
            return { ok: false, reason: 'not-configured' };
        }
        const { saviDaemonToken, saviDaemonUrl } = await this._settings.get(['saviDaemonToken', 'saviDaemonUrl']);
        const account = (await storedAccount())?.userId;
        const seenKey = `saviDaemonSeen:${JSON.stringify([account ?? '', config.baseUrl])}`;
        const explicit =
            Boolean(saviDaemonToken.trim()) ||
            normalizedBaseUrl(saviDaemonUrl) !== normalizedBaseUrl(defaultSettings.saviDaemonUrl);
        try {
            await postWatchedLine(config, {
                lang: message.lang,
                text: message.text,
                source: `watch:${message.episodeId}:${message.lineStartMs}`,
                occurredAtMs: message.occurredAtMs,
                glossedWords: message.glossedWords,
                hoverGlossedWords: message.hoverGlossedWords,
            });
        } catch (e) {
            // Fire-and-forget contract: a dropped line loses one line's exposure.
            if (isDaemonResponseError(e)) return { ok: false, reason: 'rejected' };
            const seen = (await browser.storage.local.get(seenKey))[seenKey] === true;
            return { ok: false, reason: explicit || seen ? 'unreachable' : 'not-configured' };
        }
        // A storage failure must not turn an acknowledged heard line into a
        // delivery failure. This flag only controls future warning visibility.
        try {
            if ((await storedAccount())?.userId === account) {
                await browser.storage.local.set({ [seenKey]: true });
            }
        } catch {
            /* best-effort reachability history */
        }
        return { ok: true };
    }

    private async _engagementSession(message: SaviEngagementSessionMessage): Promise<{ ok: boolean }> {
        const config = await this._daemonConfig();
        if (!config) {
            return { ok: false };
        }
        try {
            await postEngagementSession(config, {
                id: message.id,
                kind: message.kind,
                lang: message.lang,
                source: message.source,
                engagedMs: message.engagedMs,
                startedAtMs: message.startedAtMs,
                endedAtMs: message.endedAtMs,
                tzOffsetMin: message.tzOffsetMin,
                speakingMs: message.speakingMs,
                spokenTokenCount: message.spokenTokenCount,
                glossMode: message.glossMode,
            });
            return { ok: true };
        } catch (e) {
            // The content script retries once on a false response. It carries
            // the same id both times, so a first attempt that actually landed
            // is deduped daemon-side rather than double-credited.
            return { ok: false };
        }
    }

    private async _mineLine(message: SaviMineLineMessage): Promise<SaviMineLineResponse> {
        const config = await this._daemonConfig();
        if (!config) {
            return { ok: false, errorMessage: 'savi daemon URL/token not set' };
        }
        try {
            const result = await mineLine(config, {
                episodeId: message.episodeId,
                lineText: message.lineText,
                surface: message.surface,
                term: message.term,
                reading: message.reading,
                deck: message.deck,
                imageBase64: message.imageBase64,
            });
            return {
                ok: result.ok,
                noteId: result.noteId,
                hadAudio: result.hadAudio,
                hadImage: result.hadImage,
                enriched: result.enriched,
            };
        } catch (e) {
            return { ok: false, errorMessage: e instanceof Error ? e.message : String(e) };
        }
    }
}
