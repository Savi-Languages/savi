import { Fetcher, IndexedSubtitleModel, Token, TokenReading, type Tokenization } from '@/lib';
import { Anki } from '@/lib/anki';
import {
    DictionaryTrack,
    dictionaryTrackEnabled,
    getFullyKnownTokenStatus,
    SettingsProvider,
    TokenMatchStrategyPriority,
    TokenState,
    TokenStatus,
    shouldUseAnnotation,
} from '@/lib/settings';
import { DictionaryProvider } from '@/lib/dictionary-db';
import { DictionaryStatistics } from '@/lib/dictionary-statistics';
import { SubtitleCollection, SubtitleCollectionOptions } from '@/lib/subtitle-collection';
import { HAS_LETTER_REGEX, iterateOverStringInBlocks, normalizeToken } from '@/lib/util';
import {
    type InternalSubtitleModel,
    TrackState,
    type InternalToken,
    type ResolvedTokenStatusResult,
    type TokenStatusResult,
    TokenCollectionBase,
} from '../annotations/tokenCollection';

export abstract class SubtitleTokenizer extends SubtitleCollection<IndexedSubtitleModel> {
    protected _subtitles: InternalSubtitleModel[];
    protected totalSubtitlesPerTrack: Map<number, number>;
    protected readonly dictionaryProvider: DictionaryProvider;
    protected readonly settingsProvider: SettingsProvider;
    protected readonly dictionaryStatistics: DictionaryStatistics;
    protected statisticsBatchProcessedIndex: number;
    protected statisticsProcessedSubtitleIndexesByTrack: Map<number, Set<number>>;
    protected generateStatistics?: boolean; // A manual trigger will keep this a true for the remainder of this class's lifetime, unless auto is toggled off.
    protected generateStatisticsRequested: boolean; // Prevent premature cancellation during statistics generation
    protected subtitlesInterval?: ReturnType<typeof setInterval>;
    protected showingSubtitles?: IndexedSubtitleModel[];
    protected showingNeedsRefreshCount: number;
    protected buildLowerThreshold: number;
    protected buildUpperThreshold: number;
    protected initialized: boolean; // The first build after startup/reset has been completed

    protected profile: string | undefined | null;
    protected anki: Anki | undefined;
    protected readonly fetcher?: Fetcher;
    protected trackStates: TrackState[];
    protected refreshCache: Set<number>; // Re-processes these indexes on next build
    protected erroredCache: Set<number>; // Re-processes these indexes if they are in the build threshold
    protected tokenToIndexesCache: Map<string, Set<number>>;
    protected tokensForRefresh: Set<string>;
    protected externalTokenReadings: Map<string, Map<number, TokenReading[]>>;
    protected ankiState: {
        recentlyModifiedCardIds: Set<number>;
        recentlyModifiedFirstCheck: boolean;
        refreshing: boolean;
        refreshed: boolean;
        lastRefresh: number;
        triggerRefresh: boolean;
        statisticsRefreshed: boolean;
    };
    protected waniKaniState: {
        refreshing: boolean;
        refreshed: boolean;
        lastRefresh: number;
        triggerRefresh: boolean;
        statisticsRefreshed: boolean;
    };
    protected annotationsLastRefresh: number;
    protected annotationsBuilding: boolean;
    protected annotationsBuildingCurrentIndexes: Set<number>;
    protected shouldCancelBuild: boolean; // Set to true to stop current build, checked after each async calls
    protected tokenRequestFailedForTracks: Set<number>;

    protected readonly subtitleAnnotationsUpdated: (
        updatedSubtitles: IndexedSubtitleModel[],
        dt: DictionaryTrack[]
    ) => void;
    protected readonly getMediaTimeMs?: () => number;

    protected removeBuildAnkiCacheStateChangeCB?: () => void;
    protected removeBuildWaniKaniCacheStateChangeCB?: () => void;
    protected removeAnkiCardModifiedCB?: () => void;
    protected removeRequestStatisticsSnapshotCB?: () => void;
    protected removeRequestStatisticsGenerationCB?: () => void;

    constructor(
        dictionaryProvider: DictionaryProvider,
        settingsProvider: SettingsProvider,
        options: SubtitleCollectionOptions,
        mediaId: string,
        subtitleAnnotationsUpdated: (updatedSubtitles: IndexedSubtitleModel[], dt: DictionaryTrack[]) => void,
        getMediaTimeMs?: () => number,
        fetcher?: Fetcher
    ) {
        super({ ...options, returnNextToShow: true });
        this._subtitles = [];
        this.totalSubtitlesPerTrack = new Map();
        this.dictionaryProvider = dictionaryProvider;
        this.settingsProvider = settingsProvider;
        this.dictionaryStatistics = new DictionaryStatistics(settingsProvider, dictionaryProvider, mediaId);
        this.statisticsBatchProcessedIndex = 0;
        this.statisticsProcessedSubtitleIndexesByTrack = new Map();
        this.generateStatisticsRequested = false;
        this.buildLowerThreshold = 0;
        this.buildUpperThreshold = 0;
        this.initialized = false;
        this.profile = null;
        this.fetcher = fetcher;
        this.trackStates = [];
        this.subtitleAnnotationsUpdated = subtitleAnnotationsUpdated;
        this.getMediaTimeMs = getMediaTimeMs;
        this.showingNeedsRefreshCount = 0;
        this.refreshCache = new Set();
        this.erroredCache = new Set();
        this.tokenToIndexesCache = new Map();
        this.tokensForRefresh = new Set();
        this.externalTokenReadings = new Map();
        this.ankiState = {
            recentlyModifiedCardIds: new Set(),
            recentlyModifiedFirstCheck: true,
            refreshing: false,
            refreshed: false,
            lastRefresh: Date.now(),
            triggerRefresh: false,
            statisticsRefreshed: false,
        };
        this.waniKaniState = {
            refreshing: false,
            refreshed: false,
            lastRefresh: Date.now(),
            triggerRefresh: false,
            statisticsRefreshed: false,
        };
        this.annotationsLastRefresh = Date.now();
        this.annotationsBuilding = false;
        this.annotationsBuildingCurrentIndexes = new Set();
        this.shouldCancelBuild = false;
        this.tokenRequestFailedForTracks = new Set();
    }

    protected _recordTokenOccurrences(
        index: number,
        reconstructedText: string,
        tokenization: Tokenization,
        ts: TrackState
    ): void {
        const tokenOccurrences = new Map<string, number>();
        for (const token of tokenization.tokens) {
            const tokenText = reconstructedText.substring(token.pos[0], token.pos[1]).trim();
            if (!HAS_LETTER_REGEX.test(tokenText)) continue;
            tokenOccurrences.set(tokenText, (tokenOccurrences.get(tokenText) ?? 0) + 1);
        }
        ts.indexTokenOccurrences.set(index, tokenOccurrences);
    }

    protected _inferFrequencyModesFromTokenOccurrences(): void {
        for (const ts of this.trackStates) {
            if (!dictionaryTrackEnabled(ts.dt) || !ts.yt) continue;
            ts.yt.inferFrequencyModesFromTokenOccurrences(ts.indexTokenOccurrences);
        }
    }

    /**
     * If a subtitle has an existing tokenization, the existing tokens are respected.
     * This function only tokenizes the pieces of text in between the existing tokens, and returns a tokenization
     * containing both the existing and newly-computed tokens.
     */
    protected async _tokenizationModelMergedWithExistingOne(
        fullText: string,
        existingTokenization: Tokenization,
        index: number,
        ts: TrackState
    ): Promise<{ reconstructedText: string; tokenization: Tokenization } | undefined> {
        if (!ts.yt) {
            this.tokenRequestFailedForTracks.add(ts.track);
            console.error(`Yomitan not initialized`);
            existingTokenization.error = true;
            return { reconstructedText: fullText, tokenization: existingTokenization };
        }
        if (!existingTokenization.tokens.length) return this._tokenizationModel(fullText, index, ts);

        // We only respect tokens that were not generated by this class i.e. not marked __internal: true
        const externalTokens = existingTokenization.tokens.filter((t) => !(t as InternalToken).__internal);

        // To ensure that the final token list is in-order, all tokens (existing or not) are chained onto this promise
        let promise: Promise<void> = Promise.resolve();
        const reconstructedTextParts: string[] = [];
        const allTokens: Token[] = [];
        let error = false;

        iterateOverStringInBlocks(
            fullText,
            (_, blockIndex) => externalTokens[blockIndex],
            (left, right, existingToken?: Token) => {
                if (existingToken === undefined) {
                    promise = promise.then(async () => {
                        const model = await this._tokenizationModel(fullText.substring(left, right), index, ts, left);
                        if (this.shouldCancelBuild) return;
                        if (!model) {
                            error = true; // Should only be undefined if this.shouldCancelBuild
                            this.erroredCache.add(index);
                            return;
                        }
                        reconstructedTextParts.push(model.reconstructedText);
                        if (model.tokenization.tokens.length) {
                            for (const t of model.tokenization.tokens) allTokens.push(t);
                        } else if (model.tokenization.error) {
                            error = true;
                            this.erroredCache.add(index);
                        }
                    });
                } else {
                    promise = promise.then(async () => {
                        const tokenText = fullText.substring(existingToken.pos[0], existingToken.pos[1]);
                        const trimmedToken = tokenText.trim();
                        const normalizedToken = normalizeToken(trimmedToken);

                        const indexes = this.tokenToIndexesCache.get(normalizedToken);
                        if (indexes) indexes.add(index);
                        else this.tokenToIndexesCache.set(normalizedToken, new Set([index]));

                        const lemmas = await ts.yt!.lemmatize(trimmedToken);
                        if (this.shouldCancelBuild) return;
                        if (!lemmas) {
                            error = true;
                            this.erroredCache.add(index);
                            return;
                        }
                        for (const lemma of lemmas) {
                            const normalizedLemma = normalizeToken(lemma);
                            const indexes = this.tokenToIndexesCache.get(normalizedLemma);
                            if (indexes) indexes.add(index);
                            else this.tokenToIndexesCache.set(normalizedLemma, new Set([index]));
                        }

                        const states = ts.tokenStates.get(normalizedToken) ?? [];
                        const tokenStatusResult =
                            states.includes(TokenState.IGNORED) || !HAS_LETTER_REGEX.test(trimmedToken)
                                ? { status: getFullyKnownTokenStatus() }
                                : ((await this._tokenStatus(trimmedToken, normalizedToken, ts)) ?? { status: null });
                        const status = tokenStatusResult.status;
                        const source = 'source' in tokenStatusResult ? tokenStatusResult.source : undefined;
                        const token: Token = {
                            pos: [existingToken.pos[0], existingToken.pos[1]],
                            readings: existingToken.readings.map((r) => ({
                                pos: [r.pos[0], r.pos[1]],
                                reading: r.reading,
                            })),
                            status,
                            states,
                            ...ts.groupingKeysForToken(trimmedToken, lemmas, source),
                        };
                        if ('externalCandidateStatuses' in tokenStatusResult) {
                            token.externalCandidateStatuses = tokenStatusResult.externalCandidateStatuses;
                        }
                        if (token.status === null) this.erroredCache.add(index);
                        await this._updateFrequency(token, trimmedToken, index, ts);
                        await this._updatePitchAccent(token, trimmedToken, index, ts);
                        if (this.shouldCancelBuild) return;

                        reconstructedTextParts.push(tokenText);
                        allTokens.push(token);
                    });
                }
            }
        );
        try {
            await promise;
        } catch (e) {
            this.tokenRequestFailedForTracks.add(ts.track);
            console.error(`Tokenization request failed for index ${index}:`, e);
            this.erroredCache.add(index);
            existingTokenization.error = true;
            return { reconstructedText: fullText, tokenization: existingTokenization };
        }
        if (this.shouldCancelBuild) return;
        return { reconstructedText: reconstructedTextParts.join(''), tokenization: { tokens: allTokens, error } };
    }

    protected async _tokenizationModel(
        fullText: string,
        index: number,
        ts: TrackState,
        baseIndex = 0
    ): Promise<{ reconstructedText: string; tokenization: Tokenization } | undefined> {
        try {
            if (!ts.yt) throw new Error(`Yomitan not initialized for Track${ts.track + 1}`);
            const tokenizeRes = await ts.yt.tokenize(fullText);
            if (this.shouldCancelBuild) return;
            ts.yt.verifyTokenizeResult(fullText, tokenizeRes);

            const tokens: Token[] = [];
            let currentOffset = 0;
            let reconstructedTextParts = [];
            for (const tokenParts of tokenizeRes) {
                const tokenText = tokenParts.map((p) => p.text).join('');
                reconstructedTextParts.push(tokenText);
                const trimmedToken = tokenText.trim();
                const normalizedToken = normalizeToken(trimmedToken);

                const indexes = this.tokenToIndexesCache.get(normalizedToken);
                if (indexes) indexes.add(index);
                else this.tokenToIndexesCache.set(normalizedToken, new Set([index]));

                // Build token
                const token: InternalToken = {
                    pos: [baseIndex + currentOffset, baseIndex + currentOffset + tokenText.length],
                    states: ts.tokenStates.get(normalizedToken) ?? [],
                    __internal: true, // This token was generated by this class
                    readings: [],
                };
                tokens.push(token);
                currentOffset += tokenText.length;

                // Build readings
                const externalReadings = this.externalTokenReadings.get(tokenText);
                if (externalReadings) {
                    token.readings = externalReadings.get(ts.track) ?? externalReadings.values().next().value!;
                } else {
                    let currentPartOffset = 0;
                    for (const part of tokenParts) {
                        if (part.reading) {
                            token.readings.push({
                                pos: [currentPartOffset, currentPartOffset + part.text.length],
                                reading: part.reading,
                            });
                        }
                        currentPartOffset += part.text.length;
                    }
                }

                const lemmas = await ts.yt.lemmatize(trimmedToken);
                if (this.shouldCancelBuild) return;
                if (!lemmas) {
                    this.erroredCache.add(index);
                    token.status = null;
                    continue;
                }
                for (const lemma of lemmas) {
                    const normalizedLemma = normalizeToken(lemma);
                    const indexes = this.tokenToIndexesCache.get(normalizedLemma);
                    if (indexes) indexes.add(index);
                    else this.tokenToIndexesCache.set(normalizedLemma, new Set([index]));
                }

                // Build token status
                const tokenStatusResult =
                    token.states.includes(TokenState.IGNORED) || !HAS_LETTER_REGEX.test(trimmedToken)
                        ? { status: getFullyKnownTokenStatus() }
                        : ((await this._tokenStatus(trimmedToken, normalizedToken, ts)) ?? { status: null });
                const source = 'source' in tokenStatusResult ? tokenStatusResult.source : undefined;
                token.status = tokenStatusResult.status;
                const { groupingKey, lemmasGroupingKey } = ts.groupingKeysForToken(trimmedToken, lemmas, source);
                token.groupingKey = groupingKey;
                token.lemmasGroupingKey = lemmasGroupingKey;
                if ('externalCandidateStatuses' in tokenStatusResult) {
                    token.externalCandidateStatuses = tokenStatusResult.externalCandidateStatuses;
                }
                if (token.status === null) this.erroredCache.add(index);
                await this._updateFrequency(token, trimmedToken, index, ts);
                await this._updatePitchAccent(token, trimmedToken, index, ts);
                if (this.shouldCancelBuild) return;
            }

            return { reconstructedText: reconstructedTextParts.join(''), tokenization: { tokens } };
        } catch (error) {
            this.tokenRequestFailedForTracks.add(ts.track);
            console.error(`Error annotating subtitle text for Track${ts.track + 1}:`, error);
            this.erroredCache.add(index);
            return { reconstructedText: fullText, tokenization: { tokens: [], error: true } };
        }
    }

    private async _updateFrequency(token: Token, trimmedToken: string, index: number, ts: TrackState): Promise<void> {
        if (!ts.yt) throw new Error('Yomitan uninitialized - cannot update token frequency');
        if (this.initialized || ts.yt.getSupportsBulkFrequency()) {
            token.frequency = await ts.yt.frequency(trimmedToken);
        } else {
            this.refreshCache.add(index);
        }
    }

    private async _updatePitchAccent(token: Token, trimmedToken: string, index: number, ts: TrackState): Promise<void> {
        if (!ts.yt) throw new Error('Yomitan uninitialized - cannot update token pitch accent');
        if (token.status == null || !shouldUseAnnotation('pitchAccent', token.status, token.states, ts.dt)) return;
        if ((this.initialized && !this.generateStatisticsRequested) || ts.yt.getSupportsBulkPitchAccent()) {
            token.pitchAccent = await ts.yt.pitchAccent(trimmedToken);
        } else {
            this.refreshCache.add(index);
        }
    }

    private async _tokenStatus(
        trimmedToken: string,
        normalizedToken: string,
        ts: TrackState
    ): Promise<ResolvedTokenStatusResult | null> {
        if (!ts.yt) throw new Error('Yomitan uninitialized - cannot calculate token status');
        const lemmas = await ts.lemmatizeForScript(trimmedToken);
        if (this.shouldCancelBuild) return null;
        if (!lemmas) return null;

        let tokenStatusResult: ResolvedTokenStatusResult | null;
        switch (ts.dt.dictionaryTokenMatchStrategyPriority) {
            case TokenMatchStrategyPriority.EXACT:
                tokenStatusResult = await this._handlePriorityExact(normalizedToken, lemmas, ts);
                break;
            case TokenMatchStrategyPriority.LEMMA:
                tokenStatusResult = await this._handlePriorityLemma(normalizedToken, lemmas, ts);
                break;
            case TokenMatchStrategyPriority.BEST_KNOWN:
                tokenStatusResult = await this._handlePriorityKnown(normalizedToken, lemmas, ts, (tokenStatuses) =>
                    Math.max(...tokenStatuses)
                );
                break;
            case TokenMatchStrategyPriority.LEAST_KNOWN:
                tokenStatusResult = await this._handlePriorityKnown(normalizedToken, lemmas, ts, (tokenStatuses) =>
                    Math.min(...tokenStatuses)
                );
                break;
            default:
                throw new Error(`Unknown strategy priority: ${ts.dt.dictionaryTokenMatchStrategyPriority}`);
        }
        return tokenStatusResult;
    }

    private async _handlePriorityExact(
        normalizedToken: string,
        lemmas: string[],
        ts: TrackState
    ): Promise<ResolvedTokenStatusResult | null> {
        const statusResults: TokenStatusResult[] = [];

        statusResults.push(...ts.tokenCollectionExact.resolveForWord([normalizedToken]));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionLemma.resolveForWord(lemmas));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionAny.resolveForWord(normalizedToken, lemmas, true));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);

        statusResults.push(...ts.tokenCollectionExact.resolveForSentence([normalizedToken]));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionLemma.resolveForSentence(lemmas));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionAny.resolveForSentence(normalizedToken, lemmas, true));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);

        return { status: TokenStatus.UNCOLLECTED };
    }

    private async _handlePriorityLemma(
        normalizedToken: string,
        lemmas: string[],
        ts: TrackState
    ): Promise<ResolvedTokenStatusResult | null> {
        const statusResults: TokenStatusResult[] = [];

        statusResults.push(...ts.tokenCollectionLemma.resolveForWord(lemmas));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionExact.resolveForWord([normalizedToken]));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionAny.resolveForWord(normalizedToken, lemmas, false));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);

        statusResults.push(...ts.tokenCollectionLemma.resolveForSentence(lemmas));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionExact.resolveForSentence([normalizedToken]));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);
        statusResults.push(...ts.tokenCollectionAny.resolveForSentence(normalizedToken, lemmas, false));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults);

        return { status: TokenStatus.UNCOLLECTED };
    }

    private async _handlePriorityKnown(
        normalizedToken: string,
        lemmas: string[],
        ts: TrackState,
        cmp: (tokenStatuses: TokenStatus[]) => TokenStatus
    ): Promise<ResolvedTokenStatusResult | null> {
        const statusResults: TokenStatusResult[] = [];

        statusResults.push(...ts.tokenCollectionExact.resolveForWord([normalizedToken]));
        statusResults.push(...ts.tokenCollectionLemma.resolveForWord(lemmas));
        statusResults.push(...ts.tokenCollectionAny.resolveForWord(normalizedToken, lemmas, null));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults, cmp);

        statusResults.push(...ts.tokenCollectionExact.resolveForSentence([normalizedToken]));
        statusResults.push(...ts.tokenCollectionLemma.resolveForSentence(lemmas));
        statusResults.push(...ts.tokenCollectionAny.resolveForSentence(normalizedToken, lemmas, null));
        if (statusResults.length) return TokenCollectionBase.resolveTokenStatusResults(statusResults, cmp);

        return { status: TokenStatus.UNCOLLECTED };
    }
}
