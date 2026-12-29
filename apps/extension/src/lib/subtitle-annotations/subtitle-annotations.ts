import { IndexedSubtitleModel } from '@/lib';
import { dictionaryStatusCollectionEnabled, dictionaryTrackEnabled } from '@/lib/settings';
import { LemmaResults, TokenResults } from '@/lib/dictionary-db';
import { arrayEquals, HAS_LETTER_REGEX, inBatches, areTokenizationsEqual, normalizeToken } from '@/lib/util';
import { Yomitan } from '@/lib/yomitan/yomitan';
import { TrackState } from './annotations/tokenCollection';
import { AnnotationCache } from './annotation/AnnotationCache';
import {
    ANKI_REFRESH_INTERVAL,
    WANIKANI_REFRESH_INTERVAL,
    YOMITAN_RETRY_DELAY,
    TOKEN_CACHE_BUILD_AHEAD,
    TOKEN_CACHE_STATISTICS_REFRESH_INTERVAL,
    TOKEN_CACHE_BATCH_SIZE,
    TOKEN_CACHE_DEFAULT_REFRESH_INTERVAL,
    TOKEN_CACHE_BUILD_AHEAD_THRESHOLD,
} from './annotation/cache';
export { HoveredToken } from './annotation/HoveredToken';

export {
    getAnnotationsHtml,
    getAnnotationsForRender,
    ANNOTATIONS_VIDEO_RENDER_BEHIND_MS,
    ANNOTATIONS_VIDEO_RENDER_AHEAD_MS,
    type RenderedRichText,
    type RichTextWindow,
    emptyRichTextWindow,
    renderRichTextOntoSubtitles,
    renderRichTextWindow,
    renderRichTextForSubtitle,
    computeRichText,
} from './annotations/richText';
export { type InternalToken } from './annotations/tokenCollection';

let tokenCacheRefreshInterval = TOKEN_CACHE_DEFAULT_REFRESH_INTERVAL;

export class SubtitleAnnotations extends AnnotationCache {
    bind() {
        if (this.removeBuildAnkiCacheStateChangeCB) this.removeBuildAnkiCacheStateChangeCB();
        this.removeBuildAnkiCacheStateChangeCB = this.dictionaryProvider.onBuildAnkiCacheStateChange((state) =>
            this.buildAnkiCacheStateChange(state)
        );
        if (this.removeBuildWaniKaniCacheStateChangeCB) this.removeBuildWaniKaniCacheStateChangeCB();
        this.removeBuildWaniKaniCacheStateChangeCB = this.dictionaryProvider.onBuildWaniKaniCacheStateChange((state) =>
            this.buildWaniKaniCacheStateChange(state)
        );
        if (this.removeAnkiCardModifiedCB) this.removeAnkiCardModifiedCB();
        this.removeAnkiCardModifiedCB = this.dictionaryProvider.onAnkiCardModified(() => this.ankiCardWasModified());
        if (this.removeRequestStatisticsSnapshotCB) this.removeRequestStatisticsSnapshotCB();
        this.removeRequestStatisticsSnapshotCB = this.dictionaryProvider.onRequestStatisticsSnapshot(() => {
            this.dictionaryStatistics.publishSnapshot();
        });
        if (this.removeRequestStatisticsGenerationCB) this.removeRequestStatisticsGenerationCB();
        this.removeRequestStatisticsGenerationCB = this.dictionaryProvider.onRequestStatisticsGeneration(() => {
            this.requestStatisticsGeneration();
        });

        this.subtitlesInterval = setInterval(() => {
            if (!this.subtitles.length) return;

            if (
                this.generateStatistics === true &&
                this.statisticsBatchProcessedIndex < this.subtitles.length &&
                this.initialized
            ) {
                if (this.annotationsBuilding && !this.generateStatisticsRequested) this.shouldCancelBuild = true;
                this.generateStatisticsRequested = true;
                const { annotationsStartIndex, annotationsEndIndex } = this._getAnnotationsIndexes();
                void this._buildAnnotations(annotationsStartIndex, annotationsEndIndex);
                this.annotationsLastRefresh = Date.now();
            }

            if (this.getMediaTimeMs) {
                const slice = this.subtitlesAt(this.getMediaTimeMs());
                const subtitlesAreNew =
                    this.showingSubtitles === undefined ||
                    !arrayEquals(slice.showing, this.showingSubtitles, (a, b) => a.index === b.index);
                if (subtitlesAreNew) {
                    this.showingSubtitles = slice.showing;
                    this.showingNeedsRefreshCount++;
                    if (
                        this.annotationsBuilding &&
                        !this.generateStatisticsRequested &&
                        this.initialized &&
                        slice.showing.some(
                            (s) =>
                                !this.subtitles[s.index].__tokenized &&
                                !this.annotationsBuildingCurrentIndexes.has(s.index)
                        )
                    ) {
                        this.shouldCancelBuild = true;
                    }
                }
                if (this.showingNeedsRefreshCount) {
                    const { annotationsStartIndex, annotationsEndIndex } = this._getAnnotationsIndexes(
                        false,
                        slice.showing
                    );
                    void this._buildAnnotations(annotationsStartIndex, annotationsEndIndex).then((res) => {
                        if (res) this.showingNeedsRefreshCount = Math.max(0, this.showingNeedsRefreshCount - 1);
                    });
                    this.annotationsLastRefresh = Date.now();
                }
            }
            if (
                (this.tokensForRefresh.size || // Don't force a build for this.refreshCache.size as it may update too frequently for token.frequency
                    Date.now() - this.annotationsLastRefresh >= tokenCacheRefreshInterval) &&
                !this.showingNeedsRefreshCount
            ) {
                const { annotationsStartIndex, annotationsEndIndex } = this._getAnnotationsIndexes();
                void this._buildAnnotations(annotationsStartIndex, annotationsEndIndex);
                this.annotationsLastRefresh = Date.now();
            }
            if (
                (this.ankiState.triggerRefresh || Date.now() - this.ankiState.lastRefresh >= ANKI_REFRESH_INTERVAL) &&
                !this.ankiState.refreshing
            ) {
                void this._refreshAnki();
                this.ankiState.lastRefresh = Date.now();
                this.ankiState.triggerRefresh = false;
            }
            if (
                (this.waniKaniState.triggerRefresh ||
                    Date.now() - this.waniKaniState.lastRefresh >= WANIKANI_REFRESH_INTERVAL) &&
                !this.waniKaniState.refreshing
            ) {
                void this._refreshWaniKani();
                this.waniKaniState.lastRefresh = Date.now();
                this.waniKaniState.triggerRefresh = false;
            }
        }, 100);
    }

    protected async _buildAnnotations(
        annotationsStartIndex: number,
        annotationsEndIndex: number,
        init?: boolean
    ): Promise<boolean> {
        if (!this.subtitles.length) return true;
        if (this.annotationsBuilding) return false;
        let tokensRefreshed: string[] = [];
        let skipTracks: number[] = [];
        let buildWasCancelled = false;
        let updateThresholds = false;
        let statisticsBatching = false;
        let builtNewTokenization = false;
        try {
            this.annotationsBuilding = true;
            if (this.profile === null) {
                const profile = (await this.settingsProvider.activeProfile())?.name;
                if (this.profile === null) this.profile = profile;
            }
            const profile = this.profile;
            if (!this.trackStates.length) {
                this.trackStates = (await this.settingsProvider.getSingle('dictionaryTracks')).map(
                    (dt, track) => new TrackState(track, dt)
                );
                if (this.generateStatistics === undefined) {
                    this.generateStatistics = this._shouldAutoGenerateStatistics(this.trackStates.map((ts) => ts.dt));
                }
            }
            if (this.trackStates.every((t) => !dictionaryTrackEnabled(t.dt))) return true;
            if (this.shouldCancelBuild) return false;

            for (const ts of this.trackStates) {
                if (!dictionaryTrackEnabled(ts.dt) || ts.yt) continue;
                if (Date.now() - ts.ytLastResetAt < YOMITAN_RETRY_DELAY) {
                    skipTracks.push(ts.track);
                    continue;
                }
                try {
                    const yt = new Yomitan(ts.dt, this.fetcher, {
                        lemmaTokenFallback: true,
                        tokensWereModified: (token) => {
                            const indexes = this.tokenToIndexesCache.get(normalizeToken(token)) ?? [];
                            for (const index of indexes) this.refreshCache.add(index);
                        },
                    });
                    await yt.version();
                    ts.updateYomitan(yt);
                } catch (e) {
                    console.error(`YomitanTrack${ts.track + 1} version request failed:`, e);
                    ts.resetYomitan();
                }
            }

            const generatingStatistics = this.generateStatistics === true && this.initialized;
            if (generatingStatistics) {
                statisticsBatching = this.statisticsBatchProcessedIndex < this.subtitles.length;
                if (statisticsBatching) {
                    annotationsStartIndex = this.statisticsBatchProcessedIndex;
                    annotationsEndIndex = Math.min(
                        this.subtitles.length,
                        annotationsStartIndex + TOKEN_CACHE_BUILD_AHEAD
                    );
                    for (let i = annotationsStartIndex; i < annotationsEndIndex; i++) this.refreshCache.add(i);
                }
                if (!this.dictionaryStatistics.hasStatistics()) {
                    this.generateStatisticsRequested = true;
                    for (const ts of this.trackStates) {
                        if (!dictionaryTrackEnabled(ts.dt)) continue;
                        this.dictionaryStatistics.init(ts.track, this.totalSubtitlesPerTrack.get(ts.track) ?? 0);
                        this.statisticsProcessedSubtitleIndexesByTrack.set(ts.track, new Set());
                    }
                    void this.dictionaryStatistics.refreshDictionaryTokens(profile); // Init with dictionary token state
                    this.ankiState.triggerRefresh = true;
                    this.waniKaniState.triggerRefresh = true;
                    tokenCacheRefreshInterval = TOKEN_CACHE_STATISTICS_REFRESH_INTERVAL;
                }
            }
            const subtitles = !skipTracks.length
                ? this.subtitles.slice(annotationsStartIndex, annotationsEndIndex)
                : this.subtitles
                      .slice(annotationsStartIndex, annotationsEndIndex)
                      .filter((s) => !skipTracks.includes(s.track));
            if (!subtitles.length) return !skipTracks.length;

            if (this.refreshCache.size || this.tokensForRefresh.size) {
                const existingIndexes = new Set(subtitles.map((s) => s.index));
                for (const token of this.tokensForRefresh) {
                    tokensRefreshed.push(token);
                    for (const index of this.tokenToIndexesCache.get(token) ?? []) this.refreshCache.add(index);
                }
                for (const index of this.refreshCache) {
                    if (existingIndexes.has(index)) continue;
                    existingIndexes.add(index);
                    subtitles.push(this.subtitles[index]); // Process all relevant subtitles even if not in buffer
                }
            } else if (!subtitles.some((s) => this.erroredCache.has(s.index))) {
                if (
                    annotationsStartIndex >= this.buildLowerThreshold &&
                    annotationsStartIndex < this.buildUpperThreshold
                ) {
                    return true;
                }
                updateThresholds = true;
            }

            try {
                for (const subtitle of subtitles) this.annotationsBuildingCurrentIndexes.add(subtitle.index);
                await this._buildTokenAndLemmaMap(profile, subtitles);
            } finally {
                this.annotationsBuildingCurrentIndexes.clear();
            }

            const statisticsTracksToUpdate = new Set<number>();
            await inBatches(
                subtitles,
                async (batch) => {
                    await Promise.all(
                        batch.map(async ({ index, text, track, __tokenized: alreadyTokenized }) => {
                            if (this.shouldCancelBuild) return;
                            if (alreadyTokenized && !this.refreshCache.has(index) && !this.erroredCache.has(index)) {
                                return;
                            }
                            const ts = this.trackStates[track];
                            if (!dictionaryTrackEnabled(ts.dt)) return;
                            const deletedFromRefreshCache = this.refreshCache.delete(index);
                            const deletedFromErroredCache = this.erroredCache.delete(index);
                            try {
                                this.annotationsBuildingCurrentIndexes.add(index);
                                const existingTokenization = this.subtitles[index].tokenization;
                                const tokenizationModel = !existingTokenization
                                    ? await this._tokenizationModel(text, index, ts)
                                    : await this._tokenizationModelMergedWithExistingOne(
                                          text,
                                          existingTokenization,
                                          index,
                                          ts
                                      );
                                if (this.shouldCancelBuild) return;
                                if (
                                    areTokenizationsEqual(tokenizationModel?.tokenization, existingTokenization) &&
                                    !this.generateStatisticsRequested
                                ) {
                                    return;
                                }
                                builtNewTokenization = true;
                                const updatedSubtitles: IndexedSubtitleModel[] = [];
                                if (tokenizationModel) {
                                    const { tokenization, reconstructedText } = tokenizationModel;
                                    const subtitle = this.subtitles[index];
                                    subtitle.tokenization = tokenization;
                                    if (subtitle.originalText === undefined) subtitle.originalText = subtitle.text;
                                    subtitle.text = reconstructedText;
                                    subtitle.__tokenized = true;
                                    updatedSubtitles.push(subtitle);
                                    this._recordTokenOccurrences(index, reconstructedText, tokenization, ts);
                                    if (generatingStatistics) {
                                        const sentence = { ...subtitle };
                                        this.dictionaryStatistics.ingest(sentence); // Treat the entire source entry as a single sentence
                                        if (
                                            sentence.tokenization!.tokens.every(
                                                (t) =>
                                                    t.frequency !== undefined ||
                                                    !HAS_LETTER_REGEX.test(
                                                        reconstructedText.substring(t.pos[0], t.pos[1])
                                                    )
                                            )
                                        ) {
                                            this.statisticsProcessedSubtitleIndexesByTrack.get(track)!.add(index);
                                            statisticsTracksToUpdate.add(track);
                                        }
                                    }
                                }
                                this.subtitleAnnotationsUpdated(
                                    updatedSubtitles,
                                    this.trackStates.map((ts) => ts.dt)
                                );
                            } catch (e) {
                                console.error(`Error building annotations for subtitle index ${index}:`, e);
                                if (deletedFromRefreshCache) this.refreshCache.add(index);
                                else this.erroredCache.add(index);
                            } finally {
                                if (this.shouldCancelBuild) {
                                    if (deletedFromRefreshCache) this.refreshCache.add(index);
                                    else if (deletedFromErroredCache) this.erroredCache.add(index);
                                }
                                this.annotationsBuildingCurrentIndexes.delete(index);
                            }
                        })
                    );
                },
                { batchSize: TOKEN_CACHE_BATCH_SIZE }
            );

            if (statisticsTracksToUpdate.size) {
                for (const track of statisticsTracksToUpdate) {
                    const indexes = this.statisticsProcessedSubtitleIndexesByTrack.get(track)!;
                    this.dictionaryStatistics.updateProgress(track, indexes.size);
                }
                if (
                    Array.from(this.statisticsProcessedSubtitleIndexesByTrack).every(
                        ([track, indexes]) => indexes.size >= (this.totalSubtitlesPerTrack.get(track) ?? 0)
                    )
                ) {
                    tokenCacheRefreshInterval = TOKEN_CACHE_DEFAULT_REFRESH_INTERVAL;
                }
            }
            if (tokensRefreshed.length && generatingStatistics) {
                void this.dictionaryStatistics.refreshDictionaryTokens(profile);
            }

            if (this.shouldCancelBuild || skipTracks.length) {
                buildWasCancelled = true;
                tokensRefreshed = [];
                updateThresholds = false;
            }
        } finally {
            if (this.tokenRequestFailedForTracks.size) {
                tokensRefreshed = [];
                updateThresholds = false;
                for (const track of this.tokenRequestFailedForTracks) this.trackStates[track].resetYomitan();
                this.tokenRequestFailedForTracks.clear();
            } else if (!this.shouldCancelBuild && !skipTracks.length) {
                if (builtNewTokenization) this._inferFrequencyModesFromTokenOccurrences();
                this.initialized = true;
                if (statisticsBatching) {
                    this.statisticsBatchProcessedIndex = annotationsEndIndex;
                    if (annotationsEndIndex >= this.subtitles.length) {
                        this.generateStatisticsRequested = false;
                    }
                }
            }
            if (updateThresholds && !init) {
                this.buildUpperThreshold = annotationsEndIndex - TOKEN_CACHE_BUILD_AHEAD_THRESHOLD;
                this.buildLowerThreshold = annotationsStartIndex; // Build whenever the user seeks backwards
            }
            if (
                tokensRefreshed.length &&
                tokensRefreshed.length === this.tokensForRefresh.size &&
                tokensRefreshed.every((token) => this.tokensForRefresh.has(token))
            ) {
                this.tokensForRefresh.clear();
            }
            this.shouldCancelBuild = false;
            this.annotationsBuilding = false;
        }
        return !buildWasCancelled;
    }

    private async _buildTokenAndLemmaMap(
        profile: string | undefined,
        subtitles: IndexedSubtitleModel[]
    ): Promise<void> {
        const eventsPerTrack = new Map<number, string[]>();
        for (const subtitle of subtitles) {
            const eventsForTrack = eventsPerTrack.get(subtitle.track);
            if (eventsForTrack) eventsForTrack.push(subtitle.text);
            else eventsPerTrack.set(subtitle.track, [subtitle.text]);
        }

        for (const [track, texts] of eventsPerTrack.entries()) {
            const ts = this.trackStates[track];
            try {
                if (!ts.yt) continue;
                const tokenizeBulkRes = await ts.yt.tokenizeBulk(texts);
                if (
                    (ts.dt.dictionaryTokenAnnotationConfig.onStatuses.some((l) => l.pitchAccent) ||
                        ts.dt.dictionaryTokenAnnotationConfig.onStates.some((l) => l.pitchAccent)) &&
                    !ts.yt.getSupportsBulkPitchAccent() &&
                    ts.yt.getSupportsTermEntriesBulk() &&
                    this.initialized &&
                    !this.generateStatisticsRequested
                ) {
                    const tokenTexts = tokenizeBulkRes.map((tokenParts) =>
                        tokenParts
                            .map((p) => p.text)
                            .join('')
                            .trim()
                    );
                    await ts.yt.termEntriesBulk(tokenTexts, true);
                }
                if (!dictionaryStatusCollectionEnabled(ts.dt, { includeStates: true })) continue; // Still want to bulk tokenize if all statuses are enabled but no coloring
                if (this.shouldCancelBuild) return;

                for (const token of this.tokensForRefresh) {
                    ts.tokenCollectionExact.delete(token);
                    ts.tokenCollectionLemma.delete(token);
                    ts.tokenCollectionAny.delete(token);
                    ts.tokenStates.delete(token);
                }

                const forExactFormQuery = new Map<string, string[]>();
                const forLemmaFormQuery = new Map<string, string[]>();
                const forAnyFormQuery = new Map<string, string[]>();
                for (const tokenParts of tokenizeBulkRes) {
                    const token = tokenParts
                        .map((p) => p.text)
                        .join('')
                        .trim();
                    if (ts.tokenCollectionExact.enabled) ts.tokenCollectionExact.addQuery(forExactFormQuery, token);
                    if (ts.tokenCollectionLemma.enabled || ts.tokenCollectionAny.enabled) {
                        const lemmas = (await ts.lemmatizeForScript(token, false)) ?? [];
                        if (ts.tokenCollectionLemma.enabled) {
                            for (const lemma of lemmas) {
                                ts.tokenCollectionLemma.addQuery(forLemmaFormQuery, lemma);
                            }
                        }
                        if (ts.tokenCollectionAny.enabled) {
                            for (const lemma of lemmas) {
                                ts.tokenCollectionAny.addQuery(forAnyFormQuery, lemma);
                            }
                        }
                    }
                }
                if (this.shouldCancelBuild) return;

                const [exactFormResultMap, lemmaFormResultMap, anyFormResultsMap] = await Promise.all([
                    forExactFormQuery.size
                        ? this.dictionaryProvider.getBulk(
                              profile,
                              track,
                              ts.tokenCollectionExact.getAllQueries(forExactFormQuery)
                          )
                        : ({} as TokenResults),
                    forLemmaFormQuery.size
                        ? this.dictionaryProvider.getBulk(
                              profile,
                              track,
                              ts.tokenCollectionLemma.getAllQueries(forLemmaFormQuery)
                          )
                        : ({} as TokenResults),
                    forAnyFormQuery.size
                        ? this.dictionaryProvider.getByLemmaBulk(
                              profile,
                              track,
                              ts.tokenCollectionAny.getAllQueries(forAnyFormQuery)
                          )
                        : ({} as LemmaResults),
                ]);
                if (this.shouldCancelBuild) return;

                for (const [token, { states, statuses, externalCandidateStatuses, source }] of Object.entries(
                    exactFormResultMap
                )) {
                    ts.tokenCollectionExact.add(statuses, source, externalCandidateStatuses, token, states);
                }
                for (const [lemma, { states, statuses, externalCandidateStatuses, source }] of Object.entries(
                    lemmaFormResultMap
                )) {
                    ts.tokenCollectionLemma.add(statuses, source, externalCandidateStatuses, lemma, states);
                }
                for (const [lemma, lemmaResults] of Object.entries(anyFormResultsMap)) {
                    for (const { states, statuses, externalCandidateStatuses, source, token } of lemmaResults) {
                        ts.tokenCollectionAny.add(statuses, source, externalCandidateStatuses, lemma, states, token);
                    }
                }
            } catch (e) {
                console.error(`Error building token and lemma map for track ${track}:`, e);
                ts.resetYomitan();
            }
        }
    }
}
