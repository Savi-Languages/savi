import { studySubtitle } from './video-study-service';
import { watchInterestConfig, queueWatchInterest, setImmersionMode } from './watch-interest-service';
import { prepareTargets, queueTargetFeedback, queueTargetMines, drainTargetMines } from './target-service';
// Background-side orchestration for savi capture, registered as one
// extra CommandHandler in asbplayer's background handler list.
//
// SV-18: the daemon records audio through its own system tap, so the
// background owns the whole session lifecycle — daemon start/subtitles,
// relaying playback-state segment cuts (with a persisted monotonic seq),
// and finish. The session record lives in storage.session (capture-session
// module) so it survives MV3 service-worker restarts. No offscreen document
// and no tabCapture are involved anymore.

import { defaultSettings, SettingsProvider } from '@project/common/settings';
import { CommandHandler } from '@/handlers/command-handler';
import {
    SaviCaptureEndedToVideoMessage,
    SaviCaptureFrameResponse,
    SaviCaptureState,
    SaviCommand,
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
    SaviDictResponse,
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
    SaviRoamingSettingsResponse,
    SaviRequestStartMessage,
    SaviSegmentLineMessage,
    SaviSegmentLineResponse,
    SaviExplainWordMessage,
    SaviExplainWordResponse,
    SaviKanjiMessage,
    SaviKanjiResponse,
    SaviStartCaptureMessage,
    SaviStartCaptureResponse,
    SaviStopCaptureMessage,
    SaviStopCaptureResponse,
    SaviTokenizeMessage,
    SaviTokenizeResponse,
    SaviWatchedLineMessage,
    SaviWatchedLineResponse,
    SaviEngagementSessionMessage,
} from './messages';
import { currentAccessToken, daemonCredentials, storedAccount } from './account';
import {
    DEFAULT_GLOSS_THRESHOLD,
    glossThreshold as cloudGlossThreshold,
    resolveCloudBase,
    glossLine as cloudGlossLine,
    translate as cloudTranslate,
    wordBuckets as cloudWordBuckets,
    wordsProficiency as cloudWordsProficiency,
    warmProjections as cloudWarmProjections,
} from './cloud-client';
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
} from './capture-session';
import {
    browserHintFromUserAgent,
    captureState,
    finishCapture,
    lookupDict,
    mineLine,
    normalizedBaseUrl,
    postEpisodeTranscript,
    postPlaybackState,
    postSubtitles,
    postWatchedLine,
    postEngagementSession,
    SaviDaemonConfig,
    segmentLine,
    explainWord,
    lookupKanji,
    isDaemonResponseError,
    startCapture,
    tokenizeWithAnalysis,
} from './daemon-client';
import {
    getCachedDict,
    getCachedSegment,
    getCachedTokens,
    putCachedDict,
    putCachedSegment,
    putCachedTokens,
} from './persistent-cache';
import { captureVisibleTab } from '@/services/capture-visible-tab';
import { OpenSubtitlesClient } from '@/services/subtitle-sources';
import { getCachedRoamingSettings, loadRoamingSettings, putRoamingSetting } from './cloud-settings';
import { mutedSites, resetMutedSitesMemo } from './muted-sites';
import { clipWriter, type Stored } from './clip-notes';
import { isStaleCaptureSession } from './capture-staleness';

const writeClip = clipWriter(async () => (await storedAccount())?.userId, {
    get: async (key) => (await browser.storage.local.get(key))[key] as Stored | undefined,
    put: async (key, value) => browser.storage.local.set({ [key]: value }),
});

export default class SaviCommandHandler implements CommandHandler {
    private readonly _settings: SettingsProvider;

    constructor(settings: SettingsProvider) {
        this._settings = settings;
    }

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
            case 'savi-study-subtitle':
                this._settings
                    .get(['saviCloudUrl'])
                    .then(({ saviCloudUrl }) => studySubtitle(saviCloudUrl, command.message))
                    .then(sendResponse)
                    .catch(() => sendResponse('offline'));
                return true;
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

    private async _daemonConfig(): Promise<SaviDaemonConfig | null> {
        const { saviDaemonUrl, saviDaemonToken } = await this._settings.get(['saviDaemonUrl', 'saviDaemonToken']);
        const { bearer, accountJwt } = await daemonCredentials(saviDaemonToken);
        if (!saviDaemonUrl.trim() || !bearer) {
            return null;
        }
        return { baseUrl: normalizedBaseUrl(saviDaemonUrl), token: bearer, accountJwt };
    }

    // SV-8 fallback: search OpenSubtitles for the target-language subtitle when
    // the streaming player exposed none. The consumer API key comes from the
    // roaming account settings; an absent key or no result is a soft ok:false.
    private async _fetchOpenSubtitles(message: SaviOpenSubtitlesFetchMessage): Promise<SaviOpenSubtitlesFetchResponse> {
        const { openSubtitlesApiKey } = await getCachedRoamingSettings();

        if (openSubtitlesApiKey.trim().length === 0) {
            return { ok: false };
        }

        const client = new OpenSubtitlesClient({ apiKey: openSubtitlesApiKey });
        const subtitle = await client.fetchBestSubtitle({
            query: message.query,
            languages: message.languages,
            seasonNumber: message.seasonNumber,
            episodeNumber: message.episodeNumber,
        });

        if (subtitle === undefined) {
            return { ok: false };
        }

        return { ok: true, name: subtitle.fileName, content: subtitle.content };
    }

    // SV-44: the hand-driven half of the same catalogue — list candidates for a
    // query the USER typed, then download the one they pick.
    //
    // Unlike the automatic fallback above, a missing key is reported rather
    // than swallowed: this runs because someone pressed Search, and silence
    // would read as a broken button rather than as "you have not set a key".
    private async _searchOpenSubtitles(
        message: SaviOpenSubtitlesSearchMessage
    ): Promise<SaviOpenSubtitlesSearchResponse> {
        const { openSubtitlesApiKey } = await getCachedRoamingSettings();

        if (openSubtitlesApiKey.trim().length === 0) {
            return { ok: false, errorMessage: 'noApiKey' };
        }

        const client = new OpenSubtitlesClient({ apiKey: openSubtitlesApiKey });
        const results = await client.search({
            query: message.query,
            languages: message.languages,
            seasonNumber: message.seasonNumber,
            episodeNumber: message.episodeNumber,
        });

        return {
            ok: true,
            results: results.map((file) => ({
                fileId: file.fileId,
                fileName: file.fileName,
                language: file.language,
                downloadCount: file.downloadCount,
                release: file.release,
            })),
        };
    }

    private async _downloadOpenSubtitle(
        message: SaviOpenSubtitlesDownloadMessage
    ): Promise<SaviOpenSubtitlesDownloadResponse> {
        const { openSubtitlesApiKey } = await getCachedRoamingSettings();

        if (openSubtitlesApiKey.trim().length === 0) {
            return { ok: false, errorMessage: 'noApiKey' };
        }

        const client = new OpenSubtitlesClient({ apiKey: openSubtitlesApiKey });
        const { link } = await client.requestDownload(message.fileId);
        const response = await fetch(link);

        if (!response.ok) {
            return { ok: false, errorMessage: `HTTP ${response.status}` };
        }

        return { ok: true, name: message.fileName, content: await response.text() };
    }

    // Fresh roaming settings from the cloud (refreshing the local cache), so a
    // target language changed on another device takes effect on the next video.
    // loadRoamingSettings already falls back to the cache when signed out /
    // offline, so this never blocks the auto-load on the network.
    private async _roamingSettings(): Promise<SaviRoamingSettingsResponse> {
        const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
        // Dev builds roam against the local cloud too (resolveCloudBase), so the
        // target language the desktop wrote to localhost actually reaches here.
        const {
            targetLanguage,
            nativeLanguage,
            openSubtitlesApiKey,
            mutedSites: sites,
        } = await loadRoamingSettings(resolveCloudBase(saviCloudUrl));
        return { targetLanguage, nativeLanguage, openSubtitlesApiKey, mutedSites: sites };
    }

    // Push this device's site blacklist to the account. The content script that
    // wrote it cannot reach the cloud (CORS / host permission), so it hands the
    // job here.
    //
    // The list is re-read rather than sent in the message, and the memo is
    // dropped first: the write happened in a DIFFERENT context, so this one's
    // in-process mirror is stale by construction and would push the list as it
    // stood before the click.
    //
    // Failure is swallowed. Signed out or offline, the mute still holds locally
    // and the next change pushes the whole list; the cost is the usual
    // last-write-wins exposure every roaming setting already carries.
    private async _pushMutedSites(): Promise<void> {
        const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
        resetMutedSitesMemo();
        const sites = await mutedSites();
        try {
            await putRoamingSetting(resolveCloudBase(saviCloudUrl), 'mutedSites', sites);
        } catch {
            // Local list is already authoritative for this device.
        }
    }

    // Glossing (SV-40): decide + label a whole line in one cloud round trip.
    // `words` undefined = signed out / unreachable / pre-SV-40 deployment; the
    // content script then leaves the line plain. It deliberately does NOT fall
    // back to "gloss everything", which is what the old client did when its
    // known-set fetch failed — with the surface-vs-lemma bug that fallback was
    // indistinguishable from normal operation, which is why it went unnoticed.
    private async _glossLine(message: SaviGlossLineMessage): Promise<SaviGlossLineResponse> {
        const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
        try {
            const result = await cloudGlossLine(
                saviCloudUrl,
                message.lang,
                message.glossLang,
                message.line,
                message.words
            );
            return { words: result.words, threshold: result.threshold };
        } catch (e) {
            return {};
        }
    }

    // Whole subtitle translation shares the authenticated cloud provider chain.
    // Failures are converted to an unavailable response by the command dispatcher.
    private async _subtitleTranslate(message: SaviSubtitleTranslateMessage): Promise<SaviGlossTranslateResponse> {
        if (
            typeof message.text !== 'string' ||
            !message.text.trim() ||
            message.text.length > 4000 ||
            typeof message.sourceLang !== 'string' ||
            !/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(message.sourceLang) ||
            typeof message.targetLang !== 'string' ||
            !/^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/.test(message.targetLang) ||
            (message.context !== undefined && (typeof message.context !== 'string' || message.context.length > 8000))
        )
            return {};
        const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
        const result = await cloudTranslate(
            saviCloudUrl,
            message.text,
            message.targetLang,
            message.sourceLang,
            message.context
        );
        return { text: result.text, provider: result.provider };
    }

    // Word glosses use the user's known language and sentence context.
    private async _glossTranslate(message: SaviGlossTranslateMessage): Promise<SaviGlossTranslateResponse> {
        try {
            const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
            // cloud-client.translate(cloudUrl, text, targetLang=INTO, sourceLang=FROM, context):
            // the word is FROM the learning language, translated INTO the gloss language.
            const result = await cloudTranslate(
                saviCloudUrl,
                message.word,
                message.glossLang,
                message.targetLang,
                message.context
            );
            return { text: result.text, provider: result.provider };
        } catch (e) {
            return {};
        }
    }

    // Glossing (SV-13): the Known-inclusive per-lemma buckets for the target
    // language, so the content script glosses a word iff its lemma is not yet
    // Known. Empty map = signed out / unreachable → gloss all content words.
    private async _wordBuckets(message: SaviWordBucketsMessage): Promise<SaviWordBucketsResponse> {
        try {
            const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
            return { buckets: await cloudWordBuckets(saviCloudUrl, message.lang) };
        } catch (e) {
            return { buckets: {} };
        }
    }

    // Fold the cloud's Level-2 projection for this language at bind time, so
    // the first gloss of a video doesn't absorb the ~20s cold fold. Failure is
    // silent: the call exists for its server-side side effect, and glossing
    // must work whether or not it landed.
    private async _warmProjections(message: SaviWarmProjectionsMessage): Promise<SaviWarmProjectionsResponse> {
        try {
            const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
            await cloudWarmProjections(saviCloudUrl, message.lang);
            return { ok: true };
        } catch (e) {
            return {};
        }
    }

    // Glossing (SV-20): the review engine's per-lemma proficiency + the
    // roaming threshold. `proficiency` undefined = signed out / old cloud /
    // unreachable → the content script falls back to the buckets signal.
    private async _wordProficiency(message: SaviWordProficiencyMessage): Promise<SaviWordProficiencyResponse> {
        const { saviCloudUrl } = await this._settings.get(['saviCloudUrl']);
        try {
            const [proficiency, threshold] = await Promise.all([
                cloudWordsProficiency(saviCloudUrl, message.lang),
                cloudGlossThreshold(saviCloudUrl),
            ]);
            return { proficiency, threshold };
        } catch (e) {
            return { threshold: DEFAULT_GLOSS_THRESHOLD };
        }
    }

    private async _tokenize(message: SaviTokenizeMessage): Promise<SaviTokenizeResponse> {
        const config = await this._daemonConfig();
        if (!config) {
            // No daemon configured — serve anything we tokenized before.
            return { tokens: (await getCachedTokens(message.lang, message.text)) ?? [] };
        }
        try {
            const { tokens, rawTokens } = await tokenizeWithAnalysis(config, message.lang, message.text);
            if (tokens.length > 0) {
                await putCachedTokens(message.lang, message.text, tokens);
            }
            return { tokens, rawTokens };
        } catch (e) {
            // Daemon unreachable — fall back to the persistent cache so a
            // previously-seen line still hovers offline.
            return { tokens: (await getCachedTokens(message.lang, message.text)) ?? [] };
        }
    }

    // AI context-aware segmentation. Gated on the `saviAiSegmentation` setting:
    // off → empty so the content script keeps its rule-based tokens. Cache-first
    // (a previously AI-segmented line still upgrades while the daemon is offline).
    private async _segment(message: SaviSegmentLineMessage): Promise<SaviSegmentLineResponse> {
        const { saviAiSegmentation } = await this._settings.get(['saviAiSegmentation']);
        if (!saviAiSegmentation) {
            return { ai: false, tokens: [], unavailable: 'disabled' };
        }
        const config = await this._daemonConfig();
        if (!config) {
            return (
                (await getCachedSegment(message.lang, message.text)) ?? {
                    ai: false,
                    tokens: [],
                    unavailable: 'noDaemon',
                }
            );
        }
        const localGap = await this._aiCredentialGap();
        try {
            const result = await segmentLine(config, message.lang, message.text, {
                prevLines: message.prevLines,
                nextLines: message.nextLines,
                episodeId: message.episodeId,
            });
            if (result.ai && result.tokens.length > 0) {
                await putCachedSegment(message.lang, message.text, result.ai, result.tokens);
                return { ai: result.ai, tokens: result.tokens };
            }
            // The daemon's reason wins — it verified the credentials we sent.
            // The local guess covers pre-split daemons that name no reason.
            return { ai: result.ai, tokens: result.tokens, unavailable: result.unavailable ?? localGap ?? 'provider' };
        } catch (e) {
            return (
                (await getCachedSegment(message.lang, message.text)) ?? {
                    ai: false,
                    tokens: [],
                    unavailable: localGap ?? 'provider',
                }
            );
        }
    }

    // Professor-style in-context explanation of one word (the tap panel's teaching
    // note). Gated on saviAiSegmentation; null when off / no daemon / all fail. The
    // daemon disk-caches explanations, so a repeat is instant without an LLM call.
    private async _explain(message: SaviExplainWordMessage): Promise<SaviExplainWordResponse> {
        const { saviAiSegmentation } = await this._settings.get(['saviAiSegmentation']);
        if (!saviAiSegmentation) {
            return { explanation: null, unavailable: 'disabled' };
        }
        const config = await this._daemonConfig();
        if (!config) {
            return { explanation: null, unavailable: 'noDaemon' };
        }
        // The local pre-check backstops the daemon's own report: a pre-split
        // daemon names no reason, and a thrown request leaves nothing to read.
        const localGap = await this._aiCredentialGap();
        try {
            const result = await explainWord(config, message.lang, message.term, message.text, {
                reading: message.reading,
                prevLines: message.prevLines,
                nextLines: message.nextLines,
                episodeId: message.episodeId,
            });
            if (result.explanation) {
                return { explanation: result.explanation };
            }
            // The daemon's reason wins — it verified the credentials we sent.
            return { explanation: null, unavailable: result.unavailable ?? localGap ?? 'provider' };
        } catch (e) {
            return { explanation: null, unavailable: localGap ?? 'provider' };
        }
    }

    /** `'noAccount'` when we have no account credential to send — the extension
     *  is signed out, so the daemon has nothing to relay and the cloud is never
     *  reached. A LOCAL guess, used only when the daemon's own `unavailable`
     *  report is absent (pre-split daemon, or the request itself failed): the
     *  daemon is the authority on the credentials it actually received, and can
     *  distinguish states this check can't (`accountMismatch`,
     *  `accountUnverified`). */
    private async _aiCredentialGap(): Promise<'noAccount' | undefined> {
        return (await currentAccessToken()) === undefined ? 'noAccount' : undefined;
    }

    // Full kanji breakdown for the tap panel (offline KANJIDIC/RTK data — no LLM,
    // so it's not gated on the AI setting). Empty on no-daemon/error.
    private async _kanji(message: SaviKanjiMessage): Promise<SaviKanjiResponse> {
        const config = await this._daemonConfig();
        if (!config) {
            return { kanji: [] };
        }
        try {
            const kanji = await lookupKanji(config, message.lang, message.term);
            return { kanji };
        } catch (e) {
            return { kanji: [] };
        }
    }

    private async _lookupDict(message: SaviDictMessage): Promise<SaviDictResponse> {
        const config = await this._daemonConfig();
        if (!config) {
            const cached = await getCachedDict(message.lang, message.term);
            return cached ?? { entries: [], kanji: [] };
        }
        try {
            const result = await lookupDict(config, message.lang, message.term);
            // Persist non-empty results so they survive reloads + a daemon-down spell.
            if (result.entries.length > 0 || result.kanji.length > 0) {
                await putCachedDict(message.lang, message.term, result.entries, result.kanji);
            }
            return { entries: result.entries, kanji: result.kanji };
        } catch (e) {
            const cached = await getCachedDict(message.lang, message.term);
            return cached ?? { entries: [], kanji: [] };
        }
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

    // Capture the full visible tab as a JPEG data URL (background-only API).
    // The content script crops it to the video region and forwards the base64
    // to the daemon with the mine request.
    private async _captureFrame(sender: Browser.runtime.MessageSender): Promise<SaviCaptureFrameResponse> {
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

    private _startCapture(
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

    private async _stopCapture(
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

    private async _playbackState(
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

    private async _captureState(): Promise<SaviCaptureState> {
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

    private async _requestStart(message: SaviRequestStartMessage): Promise<{ requested: boolean }> {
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

/** Finish the in-flight capture when its tab closes (wired to tabs.onRemoved
 *  in the background entrypoint). Best-effort: on any failure the daemon
 *  keeps the session resumable on disk. */
export const finishCaptureForClosedTab = async (tabId: number, settings: SettingsProvider): Promise<void> => {
    const session = await getCaptureSession();

    if (session === undefined || session.tabId !== tabId) {
        return;
    }

    if (!(await clearCaptureSession(session))) return;
    const { saviDaemonUrl, saviDaemonToken } = await settings.get(['saviDaemonUrl', 'saviDaemonToken']);
    const { bearer, accountJwt } = await daemonCredentials(saviDaemonToken);

    if (!saviDaemonUrl.trim() || !bearer) {
        return;
    }

    try {
        await finishCapture(
            { baseUrl: normalizedBaseUrl(saviDaemonUrl), token: bearer, accountJwt },
            session.captureId
        );
    } catch (e) {
        console.warn('savi: finishing capture for closed tab failed', e);
    }
};
