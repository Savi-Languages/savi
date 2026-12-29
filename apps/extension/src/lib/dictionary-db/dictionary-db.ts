import { DictionaryBuildAnkiCacheState, DictionaryBuildWaniKaniCacheState } from '@/lib';
import { ApplyStrategy, DictionaryTokenSource, getFullyKnownTokenStatus, TokenStatus } from '@/lib/settings';
import { HAS_LETTER_REGEX } from '@/lib/util';
import { WaniKaniSpacedRepetitionSystem } from '@/lib/wanikani';
import { buildAnkiCachePipeline, buildWaniKaniCachePipeline } from '@/lib/dictionary-db';
import {
    DictionaryDatabase,
    type DictionaryTokenRecord,
    LOCAL_TOKEN_TRACK,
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
import { DictionaryReader } from './database/DictionaryReader';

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

export class DictionaryDB extends DictionaryReader {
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
