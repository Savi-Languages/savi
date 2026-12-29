import { DictionaryBuildAnkiCacheState, DictionaryBuildWaniKaniCacheState } from '@/lib';
import {
    ApplyStrategy,
    AsbplayerSettings,
    DictionaryTokenSource,
    ExternalWordSource,
    externalWordSourcePriority,
    getFullyKnownTokenStatus,
    isExternalWordSource,
    SettingsProvider,
    TokenStatus,
} from '@/lib/settings';
import { getTokenStatus, HAS_LETTER_REGEX, normalizeToken } from '@/lib/util';
import { WaniKaniSpacedRepetitionSystem } from '@/lib/wanikani';
import { buildAnkiCachePipeline, buildWaniKaniCachePipeline } from '@/lib/dictionary-db';
import {
    DictionaryDatabase,
    type TokenStatusInfo,
    type DictionaryWaniKaniAssignmentRecord,
    type DictionaryTokenRecord,
    type TokenResults,
    LOCAL_TOKEN_TRACK,
    type LemmaResults,
    type DictionaryLocalTokenInput,
    type DictionarySaveRecordLocalResult,
    type DictionaryDeleteRecordLocalResult,
    type DictionaryExportRecordLocalResult,
    type DictionaryImportRecordLocalResult,
    type DictionaryDeleteProfileResult,
    type DictionaryRecordsResult,
    type DictionaryAnkiCardRecordsByTrack,
    type DictionaryWaniKaniSubjectRecordsByTrack,
    type DictionaryWaniKaniAssignmentRecordsByTrack,
    type DictionaryRecordUpdateInput,
    type DictionaryRecordUpdateResult,
    type DictionaryTokenKey,
    type DictionaryRecordDeleteResult,
} from './database/schema';
import { _waniKaniStatusFromSrsStage, _applyStrategyToStates } from './database/status';
export {
    BUILD_MIN_EXPIRATION_MS,
    LOCAL_TOKEN_TRACK,
    type AnkiMeta,
    type WaniKaniDataUpdatedAt,
    type WaniKaniMeta,
    type WaniKaniMetaBuildChanges,
    type DictionaryMetaKey,
    type DictionaryBuildIdSlot,
    type DictionaryMetaRecord,
    type DictionaryTokenKey,
    type DictionaryTokenRecord,
    type DictionaryLocalTokenInput,
    type DictionaryAnkiCardKey,
    type CardInfoForDB,
    type DictionaryAnkiCardRecord,
    type _DictionaryAnkiCardRecord,
    type DictionaryWaniKaniSubjectKey,
    type WaniKaniSubjectDataForDB,
    type DictionaryWaniKaniSubjectRecord,
    type DictionaryWaniKaniAssignmentKey,
    type WaniKaniAssignmentDataForDB,
    type DictionaryWaniKaniAssignmentRecord,
    type _DictionaryDatabase,
    type TrackStateForDB,
    type WaniKaniTokenStatusInfo,
    type TokenStatusInfo,
    type TokenResults,
    type LemmaResults,
    type DictionarySaveRecordLocalResult,
    type DictionaryImportRecordLocalResult,
    type DictionaryExportRecordLocalResult,
    type DictionaryDeleteRecordLocalResult,
    type DictionaryDeleteProfileResult,
    type DictionaryAnkiCardRecordsByTrack,
    type DictionaryWaniKaniSubjectRecordsByTrack,
    type DictionaryWaniKaniAssignmentRecordWithStatus,
    type DictionaryWaniKaniAssignmentRecordsByTrack,
    type DictionaryRecordsResult,
    type DictionaryRecordUpdateInput,
    type DictionaryRecordUpdateResult,
    type DictionaryRecordDeleteResult,
} from './database/schema';
export {
    _newWaniKaniMeta,
    _buildIdExpiration,
    _ensureBuildId,
    _buildIdHealthCheck,
    _clearBuildIds,
} from './database/metadata';
export { _gatherModifiedTokens, _gatherModifiedTokensForTrack } from './database/status';

export class DictionaryDB {
    private readonly db: DictionaryDatabase;
    private readonly settingsProvider: SettingsProvider;

    constructor(settingsProvider: SettingsProvider) {
        this.db = new DictionaryDatabase();
        this.settingsProvider = settingsProvider;
    }

    async buildAnkiCache(
        inputProfile: string | undefined,
        statusUpdates: (state: DictionaryBuildAnkiCacheState) => void
    ): Promise<void> {
        const settings = await this.settingsProvider.getAll();
        return buildAnkiCachePipeline(this.db, this._getProfile(inputProfile), settings, statusUpdates);
    }

    async buildWaniKaniCache(
        inputProfile: string | undefined,
        statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void
    ): Promise<void> {
        const settings = await this.settingsProvider.getAll();
        return buildWaniKaniCachePipeline(this.db, this._getProfile(inputProfile), settings, statusUpdates);
    }

    private _getProfile(inputProfile: string | undefined): string {
        return inputProfile ?? 'Default';
    }

    private async _cardStatusMap(
        profile: string,
        track: number,
        cardIds: Iterable<number>
    ): Promise<Map<number, TokenStatusInfo>> {
        const uniqueCardIds = Array.from(new Set(cardIds));
        if (!uniqueCardIds.length) return new Map();

        return this.db.ankiCards
            .where('[cardId+track+profile]')
            .anyOf(uniqueCardIds.map((cardId) => [cardId, track, profile]))
            .toArray()
            .then((ankiCards) => {
                const cardStatusMap = new Map<number, TokenStatusInfo>();
                for (const ankiCard of ankiCards) {
                    cardStatusMap.set(ankiCard.cardId, {
                        cardId: ankiCard.cardId,
                        status: ankiCard.status,
                        suspended: ankiCard.suspended,
                    });
                }
                return cardStatusMap;
            });
    }

    private async _waniKaniSubjectStatusMap(
        profile: string,
        track: number,
        subjectIds: Iterable<number>
    ): Promise<Map<number, TokenStatusInfo>> {
        const uniqueSubjectIds = Array.from(new Set(subjectIds));
        if (!uniqueSubjectIds.length) return new Map();

        return Promise.all([
            this.db.waniKaniAssignments
                .where('[subjectId+track+profile]')
                .anyOf(uniqueSubjectIds.map((subjectId) => [subjectId, track, profile]))
                .toArray(),
            this.db.waniKaniSubjects
                .where('[subjectId+track+profile]')
                .anyOf(uniqueSubjectIds.map((subjectId) => [subjectId, track, profile]))
                .toArray(),
            this.db.meta.get([profile, track]),
        ]).then(([assignments, subjects, trackMeta]) => {
            const subjectById = new Map(subjects.map((subject) => [subject.subjectId, subject]));
            const spacedRepetitionSystemById = new Map(
                trackMeta?.waniKaniMeta.spacedRepetitionSystems.map((system) => [system.id, system]) ?? []
            );
            const assignmentBySubjectId = new Map<number, DictionaryWaniKaniAssignmentRecord>();
            for (const assignment of assignments) {
                if (!assignment.data.hidden) assignmentBySubjectId.set(assignment.subjectId, assignment);
            }

            const subjectStatusMap = new Map<number, TokenStatusInfo>();
            for (const subject of subjectById.values()) {
                if (subject.data.hidden_at) continue;
                const assignment = assignmentBySubjectId.get(subject.subjectId);
                const spacedRepetitionSystem =
                    assignment === undefined
                        ? undefined
                        : spacedRepetitionSystemById.get(subject.data.spaced_repetition_system_id);
                subjectStatusMap.set(subject.subjectId, {
                    waniKani: {
                        subjectId: subject.subjectId,
                        subjectLevel: subject.data.level,
                        assignmentId: assignment?.assignmentId,
                        availableAt: assignment?.data.available_at,
                    },
                    status:
                        assignment === undefined || spacedRepetitionSystem === undefined
                            ? TokenStatus.UNKNOWN
                            : _waniKaniStatusFromSrsStage(assignment.data.srs_stage, spacedRepetitionSystem),
                    suspended: false,
                });
            }
            return subjectStatusMap;
        });
    }

    private _statusesFromRecord(
        record: DictionaryTokenRecord,
        cardStatusMap: Map<number, TokenStatusInfo>,
        waniKaniSubjectStatusMap: Map<number, TokenStatusInfo>
    ): TokenStatusInfo[] {
        if (record.source === DictionaryTokenSource.WANIKANI) {
            return record.cardIds.flatMap((subjectId) => {
                const status = waniKaniSubjectStatusMap.get(subjectId);
                return status ? [status] : [];
            });
        }
        return record.cardIds.flatMap((cardId) => {
            const status = cardStatusMap.get(cardId);
            return status ? [status] : [];
        });
    }

    private _externalStatusesFromRecords(
        records: DictionaryTokenRecord[],
        cardStatusMap: Map<number, TokenStatusInfo>,
        waniKaniSubjectStatusMap: Map<number, TokenStatusInfo>
    ): TokenStatusInfo[] {
        return records.flatMap((record) => {
            if (record.source === DictionaryTokenSource.LOCAL) return [];
            return this._statusesFromRecord(record, cardStatusMap, waniKaniSubjectStatusMap);
        });
    }

    private _getBestKnownExternalWordToken(
        records: DictionaryTokenRecord[],
        cardStatusMap: Map<number, TokenStatusInfo>,
        waniKaniSubjectStatusMap: Map<number, TokenStatusInfo>,
        dictionaryAnkiTreatSuspended: TokenStatus | 'NORMAL'
    ): { record: DictionaryTokenRecord; statuses: TokenStatusInfo[]; status: TokenStatus } | undefined {
        let bestCandidate:
            | {
                  record: DictionaryTokenRecord & { source: ExternalWordSource };
                  statuses: TokenStatusInfo[];
                  status: TokenStatus;
              }
            | undefined;
        for (const record of records) {
            if (!isExternalWordSource(record.source)) continue;
            const statuses = this._statusesFromRecord(record, cardStatusMap, waniKaniSubjectStatusMap);
            const status = getTokenStatus(statuses, dictionaryAnkiTreatSuspended);
            if (
                bestCandidate === undefined ||
                status > bestCandidate.status ||
                (status === bestCandidate.status &&
                    externalWordSourcePriority(record.source) > externalWordSourcePriority(bestCandidate.record.source))
            ) {
                bestCandidate = {
                    record: record as DictionaryTokenRecord & { source: ExternalWordSource },
                    statuses,
                    status,
                };
            }
        }
        return bestCandidate;
    }

    private async _tokenResultsFromRecords(
        profile: string,
        track: number,
        records: DictionaryTokenRecord[],
        settings: AsbplayerSettings
    ): Promise<TokenResults> {
        if (!records.length) return {};

        const tokenRecordMap = new Map<string, DictionaryTokenRecord[]>();
        for (const record of records) {
            const val = tokenRecordMap.get(record.token);
            if (val) val.push(record);
            else tokenRecordMap.set(record.token, [record]);
        }
        const flattenedRecords = Array.from(tokenRecordMap.values()).flat();

        const [cardStatusMap, waniKaniSubjectStatusMap] = await Promise.all([
            this._cardStatusMap(
                profile,
                track,
                flattenedRecords.flatMap((record) =>
                    record.source === DictionaryTokenSource.WANIKANI ? [] : record.cardIds
                )
            ),
            this._waniKaniSubjectStatusMap(
                profile,
                track,
                flattenedRecords.flatMap((record) =>
                    record.source === DictionaryTokenSource.WANIKANI ? record.cardIds : []
                )
            ),
        ]);

        const externalCandidateStatusesByToken = new Map<string, TokenStatusInfo[]>();
        for (const [token, tokenRecords] of tokenRecordMap.entries()) {
            externalCandidateStatusesByToken.set(
                token,
                this._externalStatusesFromRecords(tokenRecords, cardStatusMap, waniKaniSubjectStatusMap)
            );
        }

        const tokenResults: TokenResults = {};

        // Prioritize local tokens
        for (const [token, tokenRecords] of tokenRecordMap.entries()) {
            for (const record of tokenRecords) {
                if (record.source !== DictionaryTokenSource.LOCAL) continue;
                tokenResults[token] = {
                    source: record.source,
                    statuses: [{ status: record.status!, suspended: false }],
                    externalCandidateStatuses: externalCandidateStatusesByToken.get(token),
                    states: record.states,
                };
                tokenRecordMap.delete(token);
                break;
            }
        }
        if (!tokenRecordMap.size) return tokenResults;

        const dictionaryAnkiTreatSuspended = settings.dictionaryTracks[track]?.dictionaryAnkiTreatSuspended ?? 'NORMAL';
        for (const [token, tokenRecords] of tokenRecordMap.entries()) {
            const candidate = this._getBestKnownExternalWordToken(
                tokenRecords,
                cardStatusMap,
                waniKaniSubjectStatusMap,
                dictionaryAnkiTreatSuspended
            );
            if (!candidate) continue;
            tokenResults[token] = {
                source: candidate.record.source,
                statuses: candidate.statuses,
                externalCandidateStatuses: externalCandidateStatusesByToken.get(token),
                states: candidate.record.states,
            };
            tokenRecordMap.delete(token);
        }
        if (!tokenRecordMap.size) return tokenResults;

        // Finally use sentence cards if needed
        for (const [token, tokenRecords] of tokenRecordMap.entries()) {
            for (const record of tokenRecords) {
                if (record.source !== DictionaryTokenSource.ANKI_SENTENCE) continue;
                const statuses = this._statusesFromRecord(record, cardStatusMap, waniKaniSubjectStatusMap);
                tokenResults[token] = {
                    source: record.source,
                    statuses,
                    externalCandidateStatuses: externalCandidateStatusesByToken.get(token),
                    states: record.states,
                };
                break;
            }
        }

        return tokenResults;
    }

    /**
     * Get the token status for a profile and track respecting the source priority.
     * External word sources are prioritized by highest status as a user may have abandoned a source.
     */
    async getBulk(inputProfile: string | undefined, track: number, tokens: string[]): Promise<TokenResults> {
        if (!tokens.length) return {};
        const profile = this._getProfile(inputProfile);
        const settings = await this.settingsProvider.getAll();

        return this.db.transaction(
            'r',
            [this.db.tokens, this.db.ankiCards, this.db.waniKaniAssignments, this.db.waniKaniSubjects, this.db.meta],
            async () => {
                const records = await this.db.tokens
                    .where('token')
                    .anyOfIgnoreCase(tokens)
                    .filter((r) => (r.track === track || r.track === LOCAL_TOKEN_TRACK) && r.profile === profile)
                    .toArray();
                return this._tokenResultsFromRecords(profile, track, records, settings);
            }
        );
    }

    /**
     * Get all tokens for a profile and track respecting the source priority.
     * External word sources are prioritized by highest status as a user may have abandoned a source.
     */
    async getAllTokens(inputProfile: string | undefined, track: number): Promise<TokenResults> {
        const profile = this._getProfile(inputProfile);
        const settings = await this.settingsProvider.getAll();

        return this.db.transaction(
            'r',
            [this.db.tokens, this.db.ankiCards, this.db.waniKaniAssignments, this.db.waniKaniSubjects, this.db.meta],
            async () => {
                const records = await this.db.tokens
                    .where('profile')
                    .equals(profile)
                    .filter((r) => r.track === track || r.track === LOCAL_TOKEN_TRACK)
                    .toArray();
                return this._tokenResultsFromRecords(profile, track, records, settings);
            }
        );
    }

    /**
     * Get the token status for a list of lemmas for a profile and track respecting the source priority.
     * External word sources are prioritized by highest status per lemma as a user may have abandoned a source.
     */
    async getByLemmaBulk(inputProfile: string | undefined, track: number, lemmas: string[]): Promise<LemmaResults> {
        if (!lemmas.length) return {};
        const normalizedLemmasSet = new Set(lemmas.map(normalizeToken));
        const profile = this._getProfile(inputProfile);
        const settings = await this.settingsProvider.getAll();

        return this.db.transaction(
            'r',
            [this.db.tokens, this.db.ankiCards, this.db.waniKaniAssignments, this.db.waniKaniSubjects, this.db.meta],
            async () => {
                return this.db.tokens
                    .where('lemmas')
                    .anyOfIgnoreCase(lemmas)
                    .distinct()
                    .filter((r) => (r.track === track || r.track === LOCAL_TOKEN_TRACK) && r.profile === profile)
                    .toArray()
                    .then(async (records) => {
                        if (!records.length) return {};
                        const lemmaRecordMap = new Map<string, DictionaryTokenRecord[]>();
                        for (const record of records) {
                            for (const lemma of record.lemmas) {
                                if (!normalizedLemmasSet.has(normalizeToken(lemma))) continue;
                                const val = lemmaRecordMap.get(lemma);
                                if (val) val.push(record);
                                else lemmaRecordMap.set(lemma, [record]);
                            }
                        }
                        const flattenedRecords = Array.from(lemmaRecordMap.values()).flat();

                        const [cardStatusMap, waniKaniSubjectStatusMap] = await Promise.all([
                            this._cardStatusMap(
                                profile,
                                track,
                                flattenedRecords.flatMap((record) =>
                                    record.source === DictionaryTokenSource.WANIKANI ? [] : record.cardIds
                                )
                            ),
                            this._waniKaniSubjectStatusMap(
                                profile,
                                track,
                                flattenedRecords.flatMap((record) =>
                                    record.source === DictionaryTokenSource.WANIKANI ? record.cardIds : []
                                )
                            ),
                        ]);

                        const externalCandidateStatusesByLemma = new Map<string, TokenStatusInfo[]>();
                        for (const [lemma, tokenRecords] of lemmaRecordMap.entries()) {
                            externalCandidateStatusesByLemma.set(
                                lemma,
                                this._externalStatusesFromRecords(tokenRecords, cardStatusMap, waniKaniSubjectStatusMap)
                            );
                        }

                        const lemmaResults: LemmaResults = {};

                        // Prioritize local tokens
                        for (const [lemma, records] of lemmaRecordMap.entries()) {
                            for (const record of records) {
                                if (record.source !== DictionaryTokenSource.LOCAL) continue;
                                let arr = lemmaResults[lemma];
                                if (!arr) {
                                    arr = [];
                                    lemmaResults[lemma] = arr;
                                }
                                arr.push({
                                    token: record.token,
                                    source: record.source,
                                    statuses: [{ status: record.status!, suspended: false }],
                                    externalCandidateStatuses: externalCandidateStatusesByLemma.get(lemma),
                                    states: record.states,
                                });
                                lemmaRecordMap.delete(lemma);
                            }
                        }
                        if (!lemmaRecordMap.size) return lemmaResults;

                        const dictionaryAnkiTreatSuspended =
                            settings.dictionaryTracks[track]?.dictionaryAnkiTreatSuspended ?? 'NORMAL';
                        for (const [lemma, records] of lemmaRecordMap.entries()) {
                            const ankiWordRecords = records.filter(
                                (record) => record.source === DictionaryTokenSource.ANKI_WORD
                            );
                            const waniKaniRecords = records.filter(
                                (record) => record.source === DictionaryTokenSource.WANIKANI
                            );
                            const bestAnkiWordStatus = this._getBestKnownExternalWordToken(
                                ankiWordRecords,
                                cardStatusMap,
                                waniKaniSubjectStatusMap,
                                dictionaryAnkiTreatSuspended
                            )?.status;
                            const bestWaniKaniStatus = this._getBestKnownExternalWordToken(
                                waniKaniRecords,
                                cardStatusMap,
                                waniKaniSubjectStatusMap,
                                dictionaryAnkiTreatSuspended
                            )?.status;
                            const source =
                                bestAnkiWordStatus !== undefined && bestWaniKaniStatus !== undefined
                                    ? bestAnkiWordStatus >= bestWaniKaniStatus
                                        ? DictionaryTokenSource.ANKI_WORD
                                        : DictionaryTokenSource.WANIKANI
                                    : bestAnkiWordStatus !== undefined
                                      ? DictionaryTokenSource.ANKI_WORD
                                      : bestWaniKaniStatus !== undefined
                                        ? DictionaryTokenSource.WANIKANI
                                        : undefined;
                            if (source === undefined) continue;
                            const relevantRecords =
                                source === DictionaryTokenSource.ANKI_WORD ? ankiWordRecords : waniKaniRecords;
                            for (const record of relevantRecords) {
                                let arr = lemmaResults[lemma];
                                if (!arr) {
                                    arr = [];
                                    lemmaResults[lemma] = arr;
                                }
                                const statuses = this._statusesFromRecord(
                                    record,
                                    cardStatusMap,
                                    waniKaniSubjectStatusMap
                                );
                                arr.push({
                                    token: record.token,
                                    source: record.source,
                                    statuses,
                                    externalCandidateStatuses: externalCandidateStatusesByLemma.get(lemma),
                                    states: record.states,
                                });
                                lemmaRecordMap.delete(lemma);
                            }
                        }
                        if (!lemmaRecordMap.size) return lemmaResults;

                        // Finally use sentence cards if needed
                        for (const [lemma, records] of lemmaRecordMap.entries()) {
                            for (const record of records) {
                                if (record.source !== DictionaryTokenSource.ANKI_SENTENCE) continue;
                                const statuses = this._statusesFromRecord(
                                    record,
                                    cardStatusMap,
                                    waniKaniSubjectStatusMap
                                );
                                const arr = lemmaResults[lemma];
                                if (arr) {
                                    arr.push({
                                        token: record.token,
                                        source: record.source,
                                        statuses,
                                        externalCandidateStatuses: externalCandidateStatusesByLemma.get(lemma),
                                        states: record.states,
                                    });
                                } else {
                                    lemmaResults[lemma] = [
                                        {
                                            token: record.token,
                                            source: record.source,
                                            statuses,
                                            externalCandidateStatuses: externalCandidateStatusesByLemma.get(lemma),
                                            states: record.states,
                                        },
                                    ];
                                }
                            }
                        }
                        return lemmaResults;
                    });
            }
        );
    }

    async saveRecordLocalBulk(
        inputProfile: string | undefined,
        localTokenInputs: DictionaryLocalTokenInput[],
        applyStates: ApplyStrategy
    ): Promise<DictionarySaveRecordLocalResult> {
        if (!localTokenInputs.length) return { savedTokens: [], deletedTokens: [] };
        const profile = this._getProfile(inputProfile);
        return this.db.transaction('rw', this.db.tokens, async () => {
            const tokenRecordMap = await _getFromSourceBulk(
                this.db,
                profile,
                LOCAL_TOKEN_TRACK,
                DictionaryTokenSource.LOCAL,
                localTokenInputs.map((l) => l.token)
            );

            const recordsToAdd: DictionaryTokenRecord[] = [];
            const tokensToDelete: string[] = [];
            for (const localTokenInput of localTokenInputs) {
                if (!HAS_LETTER_REGEX.test(localTokenInput.token)) {
                    console.error(`Cannot save local token with invalid token: ${JSON.stringify(localTokenInput)}`);
                    continue;
                }
                const existingRecord = tokenRecordMap.get(localTokenInput.token); // Ignore existing lemmas as they should be re-calculated
                if (existingRecord) {
                    if (localTokenInput.status == null) localTokenInput.status = existingRecord.status;
                    localTokenInput.states = _applyStrategyToStates(
                        existingRecord.states,
                        localTokenInput.states,
                        applyStates
                    );
                } else if (localTokenInput.status == null) {
                    localTokenInput.status = TokenStatus.UNCOLLECTED;
                }
                localTokenInput.lemmas = localTokenInput.lemmas.filter((lemma) => HAS_LETTER_REGEX.test(lemma));
                if (!localTokenInput.lemmas.length) {
                    console.error(`Cannot save local token with no lemmas: ${JSON.stringify(localTokenInput)}`);
                    continue;
                }
                if (localTokenInput.status === TokenStatus.UNCOLLECTED && !localTokenInput.states.length) {
                    if (existingRecord) {
                        tokensToDelete.push(localTokenInput.token);
                        continue;
                    } else {
                        console.error(
                            `Cannot save local token with uncollected status and no states: ${JSON.stringify(localTokenInput)}`
                        );
                        continue;
                    }
                }
                recordsToAdd.push({
                    profile,
                    track: LOCAL_TOKEN_TRACK,
                    source: DictionaryTokenSource.LOCAL,
                    token: localTokenInput.token,
                    status: localTokenInput.status,
                    lemmas: localTokenInput.lemmas,
                    states: localTokenInput.states,
                    cardIds: [],
                });
            }
            const res = await Promise.all([
                _saveRecordBulk(this.db, recordsToAdd),
                this.deleteRecordLocalBulk(inputProfile, tokensToDelete),
            ]);
            return { savedTokens: res[0], deletedTokens: res[1].deletedTokens };
        });
    }

    async deleteRecordLocalBulk(
        inputProfile: string | undefined,
        tokens: string[]
    ): Promise<DictionaryDeleteRecordLocalResult> {
        if (!tokens.length) return { deletedTokens: [] };
        const profile = this._getProfile(inputProfile);
        return this.db.transaction('rw', this.db.tokens, async () => {
            const deletedTokens = await this.db.tokens
                .where('[token+source+track+profile]')
                .anyOf(tokens.map((token) => [token, DictionaryTokenSource.LOCAL, LOCAL_TOKEN_TRACK, profile]))
                .primaryKeys();
            await this.db.tokens.bulkDelete(deletedTokens);
            return { deletedTokens };
        });
    }

    /**
     * The only export we need is local tokens, Anki can be rebuilt as needed.
     * Since our needs are simple, we can avoid using the dexie-export-import package.
     */
    async exportRecordLocalBulk(): Promise<DictionaryExportRecordLocalResult> {
        return this.db.tokens
            .filter((record) => record.source === DictionaryTokenSource.LOCAL)
            .toArray()
            .then((records) => ({
                exportedRecords: records.map((r) => ({
                    profile: r.profile,
                    token: r.token,
                    status: r.status,
                    lemmas: r.lemmas.length ? r.lemmas : undefined,
                    states: r.states.length ? r.states : undefined,
                })),
            }));
    }

    async importRecordLocalBulk(
        items: Partial<DictionaryTokenRecord>[],
        profiles: string[]
    ): Promise<DictionaryImportRecordLocalResult> {
        const defaultProfile = this._getProfile(undefined);
        if (!profiles.includes(defaultProfile)) profiles.unshift(defaultProfile);
        const fullyKnownStatus = getFullyKnownTokenStatus();

        return this.db.transaction('rw', this.db.tokens, async () => {
            const existingProfileTokens = new Map<string, Map<string, DictionaryLocalTokenInput>>();
            await this.db.tokens
                .filter((record) => record.source === DictionaryTokenSource.LOCAL)
                .each((record) => {
                    let existingTokens = existingProfileTokens.get(record.profile);
                    if (!existingTokens) {
                        existingTokens = new Map();
                        existingProfileTokens.set(record.profile, existingTokens);
                    }
                    existingTokens.set(record.token, {
                        token: record.token,
                        status: record.status,
                        lemmas: record.lemmas,
                        states: record.states,
                    });
                });

            const records: DictionaryTokenRecord[] = [];
            for (const item of items) {
                if (!item.token || !HAS_LETTER_REGEX.test(item.token)) continue;
                if (!item.profile || !profiles.includes(item.profile)) continue;
                if (!item.lemmas) item.lemmas = [];
                if (!item.states) item.states = [];
                const existingToken = existingProfileTokens.get(item.profile)?.get(item.token);
                if (existingToken) {
                    item.status = Math.max(item.status ?? TokenStatus.UNCOLLECTED, existingToken.status!); // Keep the highest for imports
                    if (!item.lemmas.length) item.lemmas = existingToken.lemmas; // Use existing lemmas only if it wasn't re-calculated
                    item.states = existingToken.states; // Treat the existing states as authoritative, TODO: expose ApplyStrategy for imports?
                }
                item.lemmas = item.lemmas.filter((lemma) => HAS_LETTER_REGEX.test(lemma));
                if (!item.lemmas.length) continue; // Cannot import tokens with no lemmas, require a different method where a tokenizer is available
                let status = item.status;
                if (item.status == null || item.status < TokenStatus.UNKNOWN) {
                    if (!item.states.length) continue; // Status cannot be uncollected unless there is a state
                    status = TokenStatus.UNCOLLECTED;
                } else if (item.status > fullyKnownStatus) {
                    status = fullyKnownStatus;
                }
                records.push({
                    profile: item.profile,
                    track: LOCAL_TOKEN_TRACK,
                    source: DictionaryTokenSource.LOCAL,
                    token: item.token,
                    status: status!,
                    lemmas: item.lemmas,
                    states: item.states,
                    cardIds: [],
                });
            }
            return { importedTokens: await _saveRecordBulk(this.db, records) };
        });
    }

    async deleteProfile(profile: string): Promise<DictionaryDeleteProfileResult> {
        return this.db.transaction(
            'rw',
            [this.db.meta, this.db.tokens, this.db.ankiCards, this.db.waniKaniSubjects, this.db.waniKaniAssignments],
            async () => {
                const deletedMetas = await this.db.meta.where('profile').equals(profile).primaryKeys();
                const deletedTokens = await this.db.tokens.where('profile').equals(profile).primaryKeys();
                const deletedAnkiCards = await this.db.ankiCards.where('profile').equals(profile).primaryKeys();
                const deletedWaniKaniSubjects = await this.db.waniKaniSubjects
                    .where('profile')
                    .equals(profile)
                    .primaryKeys();
                const deletedWaniKaniAssignments = await this.db.waniKaniAssignments
                    .where('profile')
                    .equals(profile)
                    .primaryKeys();
                await Promise.all([
                    this.db.meta.bulkDelete(deletedMetas),
                    this.db.tokens.bulkDelete(deletedTokens),
                    this.db.ankiCards.bulkDelete(deletedAnkiCards),
                    this.db.waniKaniSubjects.bulkDelete(deletedWaniKaniSubjects),
                    this.db.waniKaniAssignments.bulkDelete(deletedWaniKaniAssignments),
                ]);
                return {
                    deletedMetas,
                    deletedTokens,
                    deletedAnkiCards,
                    deletedWaniKaniSubjects,
                    deletedWaniKaniAssignments,
                };
            }
        );
    }

    async getRecords(inputProfile: string | undefined, track: number | undefined): Promise<DictionaryRecordsResult> {
        const profile = this._getProfile(inputProfile);

        return this.db.transaction(
            'r',
            [this.db.tokens, this.db.ankiCards, this.db.waniKaniAssignments, this.db.waniKaniSubjects, this.db.meta],
            async () => {
                const trackMatches = (record: { track: number }) => track === undefined || record.track === track;
                const tokenRecords =
                    track === undefined
                        ? await this.db.tokens.where('profile').equals(profile).toArray()
                        : await this.db.tokens
                              .where('profile')
                              .equals(profile)
                              .filter((r) => r.track === track || r.track === LOCAL_TOKEN_TRACK)
                              .toArray();

                const ankiCards = await this.db.ankiCards
                    .where('profile')
                    .equals(profile)
                    .filter(trackMatches)
                    .toArray();
                const ankiCardRecords: DictionaryAnkiCardRecordsByTrack = {};
                for (const record of ankiCards) {
                    const trackRecords = ankiCardRecords[record.track];
                    if (trackRecords) trackRecords[record.cardId] = record;
                    else ankiCardRecords[record.track] = { [record.cardId]: record };
                }

                const waniKaniSubjects = await this.db.waniKaniSubjects
                    .where('profile')
                    .equals(profile)
                    .filter(trackMatches)
                    .toArray();
                const waniKaniSubjectRecords: DictionaryWaniKaniSubjectRecordsByTrack = {};
                for (const subject of waniKaniSubjects) {
                    const trackRecords = waniKaniSubjectRecords[subject.track];
                    if (trackRecords) trackRecords[subject.subjectId] = subject;
                    else waniKaniSubjectRecords[subject.track] = { [subject.subjectId]: subject };
                }

                const metaRecords =
                    track === undefined
                        ? await this.db.meta.where('profile').equals(profile).toArray()
                        : await this.db.meta.get([profile, track]).then((record) => (record ? [record] : []));
                const spacedRepetitionSystemByTrack = new Map<number, Map<number, WaniKaniSpacedRepetitionSystem>>();
                for (const meta of metaRecords) {
                    spacedRepetitionSystemByTrack.set(
                        meta.track,
                        new Map(meta.waniKaniMeta.spacedRepetitionSystems.map((system) => [system.id, system]))
                    );
                }

                const waniKaniAssignments = await this.db.waniKaniAssignments
                    .where('profile')
                    .equals(profile)
                    .filter(trackMatches)
                    .toArray();
                const waniKaniAssignmentRecords: DictionaryWaniKaniAssignmentRecordsByTrack = {};
                for (const assignment of waniKaniAssignments) {
                    const subject = waniKaniSubjectRecords[assignment.track]?.[assignment.subjectId];
                    const spacedRepetitionSystem =
                        subject === undefined
                            ? undefined
                            : spacedRepetitionSystemByTrack
                                  .get(assignment.track)
                                  ?.get(subject.data.spaced_repetition_system_id);
                    const record = {
                        ...assignment,
                        status:
                            spacedRepetitionSystem === undefined
                                ? TokenStatus.UNKNOWN
                                : _waniKaniStatusFromSrsStage(assignment.data.srs_stage, spacedRepetitionSystem),
                    };
                    const trackRecords = waniKaniAssignmentRecords[assignment.track];
                    if (trackRecords) trackRecords[assignment.assignmentId] = record;
                    else waniKaniAssignmentRecords[assignment.track] = { [assignment.assignmentId]: record };
                }

                return {
                    tokenRecords,
                    ankiCardRecords,
                    waniKaniSubjectRecords,
                    waniKaniAssignmentRecords,
                };
            }
        );
    }

    async updateRecords(
        inputProfile: string | undefined,
        updates: DictionaryRecordUpdateInput[],
        applyStates: ApplyStrategy
    ): Promise<DictionaryRecordUpdateResult> {
        if (!updates.length) return { savedTokens: [], deletedTokens: [] };
        const profile = this._getProfile(inputProfile);

        return this.db.transaction('rw', this.db.tokens, async () => {
            const existingRecords = await this.db.tokens.bulkGet(updates.map((update) => update.tokenKey));
            const recordsToPut: DictionaryTokenRecord[] = [];
            const tokenKeysToDelete: DictionaryTokenKey[] = [];
            for (const [index, update] of updates.entries()) {
                const existingRecord = existingRecords[index];
                if (
                    !existingRecord ||
                    existingRecord.profile !== profile ||
                    existingRecord.source !== DictionaryTokenSource.LOCAL
                ) {
                    continue;
                }
                const nextStates = _applyStrategyToStates(existingRecord.states, update.states, applyStates);
                if (update.status === TokenStatus.UNCOLLECTED && !nextStates.length) {
                    tokenKeysToDelete.push(update.tokenKey);
                    continue;
                }
                recordsToPut.push({
                    ...existingRecord,
                    status: update.status,
                    states: nextStates,
                });
            }
            const res = await Promise.all([
                _saveRecordBulk(this.db, recordsToPut),
                this.db.tokens.bulkDelete(tokenKeysToDelete),
            ]);
            return { savedTokens: res[0], deletedTokens: tokenKeysToDelete };
        });
    }

    async deleteRecords(
        inputProfile: string | undefined,
        tokenKeys: DictionaryTokenKey[]
    ): Promise<DictionaryRecordDeleteResult> {
        if (!tokenKeys.length) return { deletedTokens: [] };
        const profile = this._getProfile(inputProfile);

        return this.db.transaction('rw', this.db.tokens, async () => {
            const existingRecords = await this.db.tokens.bulkGet(tokenKeys);
            const deletedTokens = tokenKeys.filter(
                (_, index) =>
                    existingRecords[index]?.profile === profile &&
                    existingRecords[index]?.source === DictionaryTokenSource.LOCAL
            );
            if (deletedTokens.length) await this.db.tokens.bulkDelete(deletedTokens);
            return { deletedTokens };
        });
    }
}

export async function _getFromSourceBulk(
    db: DictionaryDatabase,
    profile: string,
    track: number,
    source: DictionaryTokenSource,
    tokens: string[]
): Promise<Map<string, DictionaryTokenRecord>> {
    if (!tokens.length) return new Map();
    return db.tokens
        .where('[token+source+track+profile]')
        .anyOf(tokens.map((token) => [token, source, track, profile]))
        .toArray()
        .then((records) => {
            if (!records.length) return new Map();
            const tokenRecordMap = new Map<string, DictionaryTokenRecord>();
            for (const record of records) tokenRecordMap.set(record.token, record);
            return tokenRecordMap;
        });
}

export async function _saveRecordBulk(
    db: DictionaryDatabase,
    records: DictionaryTokenRecord[]
): Promise<DictionaryTokenKey[]> {
    if (!records.length) return [];
    return db.tokens.bulkPut(records, { allKeys: true });
}
