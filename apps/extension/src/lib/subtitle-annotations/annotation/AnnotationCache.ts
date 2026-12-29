import {
    DictionaryBuildAnkiCacheState,
    DictionaryBuildAnkiCacheStateError,
    DictionaryBuildAnkiCacheStateErrorCode,
    DictionaryBuildAnkiCacheStateType,
    DictionaryBuildWaniKaniCacheState,
    DictionaryBuildWaniKaniCacheStateError,
    DictionaryBuildWaniKaniCacheStateErrorCode,
    DictionaryBuildWaniKaniCacheStateType,
    IndexedSubtitleModel,
    TokenizedSubtitleModel,
} from '@/lib';
import { Anki } from '@/lib/anki';
import {
    ApplyStrategy,
    areDictionaryTracksEqual,
    AsbplayerSettings,
    dictionaryStatusCollectionEnabled,
    DictionaryTrack,
    dictionaryTrackEnabled,
    TokenState,
    TokenStatus,
} from '@/lib/settings';
import {
    DictionaryStatisticsAnkiDueCardsSnapshot,
    DictionaryStatisticsAnkiSnapshot,
    DictionaryStatisticsWaniKaniSnapshot,
    REVIEW_DUES,
} from '@/lib/dictionary-statistics';
import { areTokenizationsEqual, normalizeToken } from '@/lib/util';
import {
    type InternalSubtitleModel,
    originalTokenization,
    type InternalToken,
    untokenize,
} from '../annotations/tokenCollection';
import { SubtitleTokenizer } from './SubtitleTokenizer';
import { TOKEN_CACHE_BUILD_AHEAD_INIT, TOKEN_CACHE_BUILD_AHEAD } from './cache';

export abstract class AnnotationCache extends SubtitleTokenizer {
    protected abstract _buildAnnotations(startIndex: number, endIndex: number, init?: boolean): Promise<boolean>;

    get subtitles() {
        return this._subtitles;
    }

    setSubtitles(subtitles: TokenizedSubtitleModel[]) {
        for (const s of subtitles) {
            if (s.originalText === undefined) s.originalText = s.text;
        }
        const needsReset =
            subtitles.length !== this._subtitles.length ||
            subtitles.some((s) => {
                const prev = this._subtitles[s.index];
                if ((s.originalText ?? s.text) !== (prev.originalText ?? prev.text)) return true;
                return !areTokenizationsEqual(
                    originalTokenization(s.tokenization),
                    originalTokenization(prev.tokenization)
                );
            });
        if (!needsReset) {
            // Preserve the existing tokenization cache here so callers don't need to be aware of it.
            for (const s of subtitles) {
                (s as InternalSubtitleModel).text = this._subtitles[s.index].text;
                s.tokenization = this._subtitles[s.index].tokenization;
                (s as InternalSubtitleModel).__tokenized = this._subtitles[s.index].__tokenized;
            }
        }
        this._subtitles = subtitles.map((s) => ({ ...s })); // Separate internals from react state changes
        this.totalSubtitlesPerTrack.clear();
        for (const s of this._subtitles) {
            this.totalSubtitlesPerTrack.set(s.track, (this.totalSubtitlesPerTrack.get(s.track) ?? 0) + 1);
        }
        super.setSubtitles(this._subtitles);
        if (needsReset) {
            this._resetCache();
            this.refreshCache.clear();
            this.erroredCache.clear();
            this.tokenToIndexesCache.clear();
            this.tokensForRefresh.clear();
            this.externalTokenReadings.clear();
            for (const subtitle of this._subtitles) {
                if (!subtitle.tokenization) continue;
                for (const token of subtitle.tokenization.tokens) {
                    if ((token as InternalToken).__internal) continue;
                    if (!token.readings.length) continue;
                    const tokenText = subtitle.text.substring(token.pos[0], token.pos[1]);
                    let externalReadings = this.externalTokenReadings.get(tokenText);
                    if (!externalReadings) {
                        externalReadings = new Map();
                        this.externalTokenReadings.set(tokenText, externalReadings);
                    }
                    externalReadings.set(subtitle.track, token.readings);
                }
            }
            const { annotationsStartIndex, annotationsEndIndex } = this._getAnnotationsIndexes(true);
            void this._buildAnnotations(annotationsStartIndex, annotationsEndIndex, true);
        }
    }

    private _resetCache() {
        if (this.annotationsBuilding) this.shouldCancelBuild = true;
        this.profile = null;
        this.anki = undefined;
        this.trackStates.forEach((ts) => ts.resetYomitan());
        this.trackStates = [];
        this.showingSubtitles = undefined;
        this.showingNeedsRefreshCount = 0;
        this.dictionaryStatistics.reset();
        this.statisticsBatchProcessedIndex = 0;
        this.statisticsProcessedSubtitleIndexesByTrack.clear();
        this.generateStatisticsRequested = false;
        this.ankiState.recentlyModifiedCardIds.clear();
        this.ankiState.recentlyModifiedFirstCheck = true;
        this.ankiState.refreshed = false;
        this.ankiState.lastRefresh = Date.now();
        this.ankiState.triggerRefresh = false;
        this.ankiState.statisticsRefreshed = false;
        this.waniKaniState.refreshed = false;
        this.waniKaniState.lastRefresh = Date.now();
        this.waniKaniState.triggerRefresh = false;
        this.waniKaniState.statisticsRefreshed = false;
        this.annotationsLastRefresh = Date.now();
        this._subtitles.forEach(untokenize);
        this.buildLowerThreshold = 0;
        this.buildUpperThreshold = 0;
        this.initialized = false;
    }

    reset() {
        this.setSubtitles([]);
    }

    settingsUpdated(settings: AsbplayerSettings) {
        let settingsAreEqual =
            (!this.anki ||
                (this.anki.ankiConnectUrl === settings.ankiConnectUrl &&
                    this.anki.ankiConnectApiKey === settings.ankiConnectApiKey)) &&
            this.trackStates.length === settings.dictionaryTracks.length;
        for (const [index, dt] of settings.dictionaryTracks.entries()) {
            const ts = this.trackStates[index];
            if (ts && areDictionaryTracksEqual(ts.dt, dt)) continue;
            settingsAreEqual = false;
            break;
        }
        if (settingsAreEqual) return;

        this._updateGenerateStatistics(
            this.trackStates.map((ts) => ts.dt),
            settings.dictionaryTracks
        );

        const subtitlesToReset: InternalSubtitleModel[] = []; // Tracks that went from enabled to disabled need all subscribers to purge their richText
        for (const ts of this.trackStates) {
            if (!dictionaryTrackEnabled(ts.dt)) continue; // Already disabled
            const newDt = settings.dictionaryTracks[ts.track];
            if (newDt && dictionaryTrackEnabled(newDt)) continue; // We will be processing, keep current richText on screen until then
            subtitlesToReset.push(...this._subtitles.filter((s) => s.track === ts.track));
            ts.updateDictionaryTrack(newDt);
        }
        if (subtitlesToReset.length) {
            for (const s of subtitlesToReset) {
                untokenize(s);
            }
            this.subtitleAnnotationsUpdated(subtitlesToReset, settings.dictionaryTracks);
        }
        this._resetCache();
        const { annotationsStartIndex, annotationsEndIndex } = this._getAnnotationsIndexes(true);
        void this._buildAnnotations(annotationsStartIndex, annotationsEndIndex, true);
    }

    tokensWereModified(modifiedTokens: string[]) {
        for (const token of modifiedTokens) this.tokensForRefresh.add(normalizeToken(token));
    }

    buildAnkiCacheStateChange(state: DictionaryBuildAnkiCacheState) {
        this.tokensWereModified(state.body?.modifiedTokens ?? []);
        if (state.type === DictionaryBuildAnkiCacheStateType.error) {
            const body = state.body as DictionaryBuildAnkiCacheStateError;
            if (
                body?.code === DictionaryBuildAnkiCacheStateErrorCode.noAnki ||
                body?.code === DictionaryBuildAnkiCacheStateErrorCode.noYomitan
            ) {
                this.ankiState.statisticsRefreshed = false;
            }
            if (body) {
                console.error(
                    `Dictionary Anki cache build error (${body.code} - ${body.msg}): ${JSON.stringify(body.data ?? {})}`
                );
            } else {
                console.error(`Dictionary Anki cache build error: Unknown error`);
            }
            if (body?.code !== DictionaryBuildAnkiCacheStateErrorCode.concurrentBuild) {
                this.ankiState.recentlyModifiedCardIds.clear();
                this.ankiState.recentlyModifiedFirstCheck = false;
            }
        } else if (state.type === DictionaryBuildAnkiCacheStateType.stats) {
            this.ankiState.statisticsRefreshed = false;
        }
    }

    buildWaniKaniCacheStateChange(state: DictionaryBuildWaniKaniCacheState) {
        this.tokensWereModified(state.body.modifiedTokens ?? []);
        if (state.type === DictionaryBuildWaniKaniCacheStateType.error) {
            const body = state.body as DictionaryBuildWaniKaniCacheStateError;
            if (
                body?.code === DictionaryBuildWaniKaniCacheStateErrorCode.invalidWaniKaniToken ||
                body?.code === DictionaryBuildWaniKaniCacheStateErrorCode.noYomitan
            ) {
                this.waniKaniState.statisticsRefreshed = false;
            }
            console.error(
                `Dictionary WaniKani cache build error (${body.code} - ${body.msg}): ${JSON.stringify(body.data ?? {})}`
            );
        } else if (state.type === DictionaryBuildWaniKaniCacheStateType.stats) {
            this.waniKaniState.statisticsRefreshed = false;
        }
    }

    ankiCardWasModified() {
        this.ankiState.triggerRefresh = true;
        this.ankiState.statisticsRefreshed = false;
    }

    async saveTokenLocal(
        track: number,
        token: string,
        status: TokenStatus | null,
        states: TokenState[],
        applyStates: ApplyStrategy
    ): Promise<void> {
        if (this.profile === null) return;
        const profile = this.profile;
        const ts = this.trackStates[track];
        if (!ts || !dictionaryTrackEnabled(ts.dt) || !ts.yt) return;

        const lemmas = await ts.yt.lemmatize(token);
        if (!lemmas) return;
        await this.dictionaryProvider.saveRecordLocalBulk(profile, [{ token, status, lemmas, states }], applyStates);
        this.tokensForRefresh.add(normalizeToken(token));
        for (const lemma of lemmas) this.tokensForRefresh.add(normalizeToken(lemma));
    }

    requestStatisticsGeneration() {
        this.generateStatistics = true;
    }

    private async _checkAnkiRecentlyModifiedCards(profile: string | undefined, fields: string[], decks: string[]) {
        try {
            if (!this.anki) throw new Error('Anki not initialized');
            const cardIds = await this.anki.findRecentlyEditedOrReviewedCards(1, fields, decks); // Can't efficiently poll suspended status
            if (
                cardIds.length === this.ankiState.recentlyModifiedCardIds.size &&
                cardIds.every((cardId) => this.ankiState.recentlyModifiedCardIds.has(cardId))
            ) {
                if (this.ankiState.recentlyModifiedFirstCheck) this.ankiState.recentlyModifiedFirstCheck = false;
                return;
            }
            this.ankiState.recentlyModifiedCardIds = new Set(cardIds);
            if (this.ankiState.recentlyModifiedFirstCheck) {
                this.ankiState.recentlyModifiedFirstCheck = false;
                return;
            }
            await this.dictionaryProvider.buildAnkiCache(profile, await this.settingsProvider.getAll());
            this.ankiState.triggerRefresh = true;
            this.ankiState.statisticsRefreshed = false;
        } catch (e) {
            console.error(`Error checking Anki recently modified cards:`, e);
            this.anki = undefined;
            this.ankiState.recentlyModifiedCardIds.clear();
            this.ankiState.recentlyModifiedFirstCheck = false;
        }
    }

    protected async _refreshAnki() {
        if (this.profile === null || !this.trackStates.length) return;
        const profile = this.profile;

        if (this.ankiState.refreshing) return;
        try {
            this.ankiState.refreshing = true;
            if (!this.anki) {
                try {
                    const settings = await this.settingsProvider.getAll();
                    this.anki = new Anki(settings, this.fetcher);
                    const permission = (await this.anki.requestPermission()).permission;
                    if (permission !== 'granted') throw new Error(`permission ${permission}`);
                } catch (e) {
                    console.warn('Anki permission request failed:', e);
                    this.anki = undefined;
                }
            }

            const allFieldsSet = new Set<string>();
            for (const ts of this.trackStates) {
                if (!dictionaryStatusCollectionEnabled(ts.dt, { includeStates: false })) continue;
                for (const field of ts.dt.dictionaryAnkiWordFields.concat(ts.dt.dictionaryAnkiSentenceFields)) {
                    allFieldsSet.add(field);
                }
            }
            const fields = Array.from(allFieldsSet);
            const allDecksSet = new Set<string>();
            for (const ts of this.trackStates) {
                if (!dictionaryStatusCollectionEnabled(ts.dt, { includeStates: false })) continue;
                if (!ts.dt.dictionaryAnkiDecks.length) {
                    allDecksSet.clear(); // Query all decks
                    break;
                }
                for (const deck of ts.dt.dictionaryAnkiDecks) allDecksSet.add(deck);
            }
            const decks = Array.from(allDecksSet);

            if (this.anki && !this.ankiState.refreshed) {
                await this.dictionaryProvider.buildAnkiCache(profile, await this.settingsProvider.getAll()); // Keep cache updated without user action
                this.ankiState.refreshed = true;
            }
            await this._checkAnkiRecentlyModifiedCards(profile, fields, decks);
            await this._refreshAnkiStatistics(profile, fields, decks);
        } catch (e) {
            console.warn('Anki refresh failed:', e);
            this.ankiState.refreshed = false;
        } finally {
            this.ankiState.refreshing = false;
        }
    }

    private async _refreshAnkiStatistics(profile: string | undefined, fields: string[], decks: string[]) {
        if (!this.generateStatistics) return;
        if (this.ankiState.statisticsRefreshed) return;

        const startedAt = Date.now();
        try {
            if (!this.anki) throw new Error('Anki not initialized');

            const ankiCardRecords = (await this.dictionaryProvider.getRecords(profile, undefined)).ankiCardRecords;
            const cardsInfo: DictionaryStatisticsAnkiSnapshot['cardsInfo'] = {};
            const cardsStatus: NonNullable<DictionaryStatisticsAnkiSnapshot['cardsStatus']> = {};
            for (const cardRecords of Object.values(ankiCardRecords)) {
                for (const cardRecord of Object.values(cardRecords)) {
                    cardsInfo[cardRecord.cardId] = cardRecord.data!;
                    cardsStatus[cardRecord.cardId] = cardRecord.status;
                }
            }

            // Fallback to requesting from Anki if extension and therefore the db hasn't been updated
            if (Object.keys(cardsInfo).length && !Object.values(cardsInfo)[0]) {
                for (const cardInfo of await this.anki.cardsInfo(Object.keys(cardsInfo).map((id) => parseInt(id)))) {
                    cardsInfo[cardInfo.cardId] = {
                        deckName: cardInfo.deckName,
                        modelName: cardInfo.modelName,
                        due: cardInfo.due,
                    };
                }
            }

            const dueCards: DictionaryStatisticsAnkiDueCardsSnapshot = {};
            for (const due of REVIEW_DUES) dueCards[due] = await this.anki.findCardsDueBy(due, fields, decks);
            const totalCards = Object.keys(cardsStatus).length;
            this.dictionaryStatistics.replaceAnkiSnapshot({
                available: true,
                progress: {
                    current: totalCards,
                    total: totalCards,
                    startedAt,
                },
                cardsInfo,
                cardsStatus,
                dueCards,
            });
            this.ankiState.statisticsRefreshed = true;
        } catch (e) {
            console.error('Error refreshing Anki for statistics:', e);
            this.anki = undefined;
            this.dictionaryStatistics.replaceAnkiSnapshot({
                available: false,
                cardsInfo: {},
                cardsStatus: {},
                dueCards: {},
            });
        }
    }

    protected async _refreshWaniKani() {
        if (this.profile === null || !this.trackStates.length) return;
        const profile = this.profile;

        if (this.waniKaniState.refreshing) return;
        try {
            this.waniKaniState.refreshing = true;
            if (
                !this.trackStates.some(
                    (ts) =>
                        dictionaryStatusCollectionEnabled(ts.dt, { includeStates: false }) &&
                        ts.dt.dictionaryWaniKaniApiToken.trim()
                )
            ) {
                return;
            }
            if (!this.waniKaniState.refreshed) {
                await this.dictionaryProvider.buildWaniKaniCache(profile); // Don't need to poll on tokensModified since users can't mine to it unlike Anki
                this.waniKaniState.refreshed = true;
            }
            await this._refreshWaniKaniStatistics(profile);
        } catch (e) {
            this.waniKaniState.refreshed = false;
            console.warn('WaniKani refresh failed:', e);
        } finally {
            this.waniKaniState.refreshing = false;
        }
    }

    private async _refreshWaniKaniStatistics(profile: string | undefined): Promise<void> {
        if (!this.generateStatistics) return;
        if (this.waniKaniState.statisticsRefreshed) return;

        const waniKaniSnapshots: Record<number, DictionaryStatisticsWaniKaniSnapshot> = {};
        for (const ts of this.trackStates) {
            if (!dictionaryStatusCollectionEnabled(ts.dt, { includeStates: false })) continue;

            try {
                const records = await this.dictionaryProvider.getRecords(profile, ts.track);
                waniKaniSnapshots[ts.track] = {
                    available: true,
                    assignments: Object.values(records.waniKaniAssignmentRecords?.[ts.track] ?? {}),
                    subjects: records.waniKaniSubjectRecords?.[ts.track] ?? {},
                };
            } catch (e) {
                console.error(`Error refreshing WaniKani for Track${ts.track + 1} statistics:`, e);
                waniKaniSnapshots[ts.track] = { available: false, assignments: [], subjects: {} };
            }
        }
        this.waniKaniState.statisticsRefreshed = true;
        if (!Object.keys(waniKaniSnapshots).length) return;
        this.dictionaryStatistics.replaceWaniKaniSnapshots(waniKaniSnapshots);
    }

    protected _shouldAutoGenerateStatistics(dictionaryTracks: DictionaryTrack[]) {
        return dictionaryTracks.some((dt) => dictionaryTrackEnabled(dt) && dt.dictionaryAutoGenerateStatistics);
    }

    private _updateGenerateStatistics(oldTracks: DictionaryTrack[], newTracks: DictionaryTrack[]) {
        const wasEnabled = this._shouldAutoGenerateStatistics(oldTracks);
        const nowEnabled = this._shouldAutoGenerateStatistics(newTracks);
        if (wasEnabled && !nowEnabled) this.generateStatistics = false;
        else this.generateStatistics = this.generateStatistics || nowEnabled;
    }

    protected _getAnnotationsIndexes(init?: boolean, subtitles?: IndexedSubtitleModel[]) {
        if (!subtitles?.length) {
            if (this.getMediaTimeMs) {
                const slice = this.subtitlesAt(this.getMediaTimeMs());
                subtitles = slice.showing;
                if (!subtitles.length) subtitles = slice.nextToShow ?? [];
            } else {
                return { annotationsStartIndex: 0, annotationsEndIndex: this.subtitles.length };
            }
        }
        const tokenCacheBuildAhead = init ? TOKEN_CACHE_BUILD_AHEAD_INIT : TOKEN_CACHE_BUILD_AHEAD;
        if (!subtitles.length) return { annotationsStartIndex: 0, annotationsEndIndex: tokenCacheBuildAhead };
        const annotationsStartIndex = Math.min(...subtitles.map((s) => s.index));
        const annotationsEndIndex = Math.max(...subtitles.map((s) => s.index)) + 1 + tokenCacheBuildAhead;
        return { annotationsStartIndex, annotationsEndIndex };
    }

    unbind() {
        this.reset();
        if (this.removeBuildAnkiCacheStateChangeCB) {
            this.removeBuildAnkiCacheStateChangeCB();
            this.removeBuildAnkiCacheStateChangeCB = undefined;
        }
        if (this.removeBuildWaniKaniCacheStateChangeCB) {
            this.removeBuildWaniKaniCacheStateChangeCB();
            this.removeBuildWaniKaniCacheStateChangeCB = undefined;
        }
        if (this.removeAnkiCardModifiedCB) {
            this.removeAnkiCardModifiedCB();
            this.removeAnkiCardModifiedCB = undefined;
        }
        if (this.removeRequestStatisticsSnapshotCB) {
            this.removeRequestStatisticsSnapshotCB();
            this.removeRequestStatisticsSnapshotCB = undefined;
        }
        if (this.removeRequestStatisticsGenerationCB) {
            this.removeRequestStatisticsGenerationCB();
            this.removeRequestStatisticsGenerationCB = undefined;
        }
        if (this.subtitlesInterval) {
            clearInterval(this.subtitlesInterval);
            this.subtitlesInterval = undefined;
        }
    }
}
