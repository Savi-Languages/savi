import { SettingsProvider } from '@/lib/settings';
import {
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
    SaviOpenSubtitlesFetchMessage,
    SaviOpenSubtitlesFetchResponse,
    SaviOpenSubtitlesSearchMessage,
    SaviOpenSubtitlesSearchResponse,
    SaviOpenSubtitlesDownloadMessage,
    SaviOpenSubtitlesDownloadResponse,
    SaviRoamingSettingsResponse,
    SaviSegmentLineMessage,
    SaviSegmentLineResponse,
    SaviExplainWordMessage,
    SaviExplainWordResponse,
    SaviKanjiMessage,
    SaviKanjiResponse,
    SaviTokenizeMessage,
    SaviTokenizeResponse,
} from '../messages';
import { currentAccessToken, daemonCredentials } from '../account';
import {
    DEFAULT_GLOSS_THRESHOLD,
    glossThreshold as cloudGlossThreshold,
    resolveCloudBase,
    glossLine as cloudGlossLine,
    translate as cloudTranslate,
    wordBuckets as cloudWordBuckets,
    wordsProficiency as cloudWordsProficiency,
    warmProjections as cloudWarmProjections,
} from '../cloud-client';
import {
    lookupDict,
    normalizedBaseUrl,
    SaviDaemonConfig,
    segmentLine,
    explainWord,
    lookupKanji,
    tokenizeWithAnalysis,
} from '../capture/daemon-client';
import {
    getCachedDict,
    getCachedSegment,
    getCachedTokens,
    putCachedDict,
    putCachedSegment,
    putCachedTokens,
} from '../persistent-cache';
import { OpenSubtitlesClient } from '@/features/subtitles/subtitle-sources';
import { getCachedRoamingSettings, loadRoamingSettings, putRoamingSetting } from '../cloud-settings';
import { mutedSites, resetMutedSitesMemo } from '../muted-sites';

export abstract class StudyCommands {
    protected readonly _settings: SettingsProvider;

    constructor(settings: SettingsProvider) {
        this._settings = settings;
    }

    protected async _daemonConfig(): Promise<SaviDaemonConfig | null> {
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
    protected async _fetchOpenSubtitles(
        message: SaviOpenSubtitlesFetchMessage
    ): Promise<SaviOpenSubtitlesFetchResponse> {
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
    protected async _searchOpenSubtitles(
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

    protected async _downloadOpenSubtitle(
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
    protected async _roamingSettings(): Promise<SaviRoamingSettingsResponse> {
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
    protected async _pushMutedSites(): Promise<void> {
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
    protected async _glossLine(message: SaviGlossLineMessage): Promise<SaviGlossLineResponse> {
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
    protected async _subtitleTranslate(message: SaviSubtitleTranslateMessage): Promise<SaviGlossTranslateResponse> {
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
    protected async _glossTranslate(message: SaviGlossTranslateMessage): Promise<SaviGlossTranslateResponse> {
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
    protected async _wordBuckets(message: SaviWordBucketsMessage): Promise<SaviWordBucketsResponse> {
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
    protected async _warmProjections(message: SaviWarmProjectionsMessage): Promise<SaviWarmProjectionsResponse> {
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
    protected async _wordProficiency(message: SaviWordProficiencyMessage): Promise<SaviWordProficiencyResponse> {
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

    protected async _tokenize(message: SaviTokenizeMessage): Promise<SaviTokenizeResponse> {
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
    protected async _segment(message: SaviSegmentLineMessage): Promise<SaviSegmentLineResponse> {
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
    protected async _explain(message: SaviExplainWordMessage): Promise<SaviExplainWordResponse> {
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
                offsetUtf16: message.offsetUtf16,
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
    protected async _kanji(message: SaviKanjiMessage): Promise<SaviKanjiResponse> {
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

    protected async _lookupDict(message: SaviDictMessage): Promise<SaviDictResponse> {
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
}
