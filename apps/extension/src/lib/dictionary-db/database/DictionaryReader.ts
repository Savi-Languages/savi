import {
    AsbplayerSettings,
    DictionaryTokenSource,
    ExternalWordSource,
    externalWordSourcePriority,
    isExternalWordSource,
    SettingsProvider,
    TokenStatus,
} from '@/lib/settings';
import { getTokenStatus, normalizeToken } from '@/lib/util';
import {
    DictionaryDatabase,
    type TokenStatusInfo,
    type DictionaryWaniKaniAssignmentRecord,
    type DictionaryTokenRecord,
    type TokenResults,
    LOCAL_TOKEN_TRACK,
    type LemmaResults,
} from './schema';
import { _waniKaniStatusFromSrsStage } from './status';

export abstract class DictionaryReader {
    protected readonly db: DictionaryDatabase;
    protected readonly settingsProvider: SettingsProvider;

    constructor(settingsProvider: SettingsProvider) {
        this.db = new DictionaryDatabase();
        this.settingsProvider = settingsProvider;
    }

    protected _getProfile(inputProfile: string | undefined): string {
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
}
