import { DictionaryBuildWaniKaniCacheState, Progress } from '@/lib';
import { DictionaryTokenSource } from '@/lib/settings';
import { HAS_LETTER_REGEX, inBatches } from '@/lib/util';
import {
    _DictionaryDatabase,
    _buildIdHealthCheck,
    _clearBuildIds,
    DictionaryMetaKey,
    DictionaryTokenRecord,
    _gatherModifiedTokensForTrack,
    _getFromSourceBulk,
    _saveRecordBulk,
} from '@/lib/dictionary-db';
import {
    type WaniKaniTrackStatesForDB,
    type WaniKaniTrackStats,
    type ModifiedTokensByTrack,
    _modifiedTokensForTrack,
    _publishWaniKaniTrackErrors,
    _publishWaniKaniTrackStats,
    type WaniKaniTrackStateForDB,
    _updateBuildWaniKaniCacheProgress,
} from './resources';

export async function _processWaniKaniTracks(
    db: _DictionaryDatabase,
    profile: string,
    buildId: string,
    trackStates: WaniKaniTrackStatesForDB,
    trackStats: WaniKaniTrackStats[],
    modifiedTokensByTrack: ModifiedTokensByTrack,
    activeTracks: DictionaryMetaKey[],
    buildTs: number,
    statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void
): Promise<void> {
    let error: any;
    let errorTracks: number[] = [];

    try {
        for (const [track, ts] of trackStates.entries()) {
            const progress: Progress = {
                current: 0,
                total: ts.affectedSubjectIds.size,
                startedAt: Date.now(),
            };
            let importedTokens: Set<string>;
            try {
                importedTokens = await _buildWaniKaniTokensForTrack(
                    db,
                    profile,
                    track,
                    ts,
                    buildId,
                    activeTracks,
                    progress,
                    _modifiedTokensForTrack(modifiedTokensByTrack, track),
                    statusUpdates
                );
            } catch (e) {
                errorTracks = [track];
                throw e;
            }
            trackStats.find((stats) => stats.track === track)!.numImportedTokens = importedTokens.size;
        }

        await _saveWaniKaniTrackMetadataForDB(db, profile, buildId, activeTracks, trackStates);
    } catch (e) {
        error = e;
        console.error(e);
    } finally {
        await _clearBuildIds(db, activeTracks, buildId, 'waniKani');
        if (error) {
            if (!errorTracks.length) errorTracks = Array.from(trackStates.keys());
            _publishWaniKaniTrackErrors(statusUpdates, errorTracks, error, modifiedTokensByTrack);
        } else {
            _publishWaniKaniTrackStats(statusUpdates, buildTs, trackStats, modifiedTokensByTrack);
        }
    }
}

async function _buildWaniKaniTokensForTrack(
    db: _DictionaryDatabase,
    profile: string,
    track: number,
    ts: WaniKaniTrackStateForDB,
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    progress: Progress,
    modifiedTokens: Set<string>,
    statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void
): Promise<Set<string>> {
    const affectedSubjectIds = Array.from(ts.affectedSubjectIds);
    const importedTokens = new Set<string>();
    if (!affectedSubjectIds.length) return importedTokens;
    const waniKaniTokenStatus = null; // Calculate when getting due to certain settings

    const subjects = await db.waniKaniSubjects
        .where('[subjectId+track+profile]')
        .anyOf(affectedSubjectIds.map((subjectId) => [subjectId, track, profile]))
        .toArray();
    const subjectById = new Map(subjects.map((subject) => [subject.subjectId, subject]));

    await inBatches(
        affectedSubjectIds,
        async (batch) => {
            const batchSubjectIds = new Set(batch);
            const existingRecords = await db.tokens
                .where('cardIds')
                .anyOf(batch)
                .distinct()
                .filter(
                    (record) =>
                        record.profile === profile &&
                        record.track === track &&
                        record.source === DictionaryTokenSource.WANIKANI
                )
                .toArray();
            const newSubjectIdsByToken = new Map<string, Set<number>>();
            const subjectsToTokenize: { subjectId: number; characters: string }[] = [];
            for (const subjectId of batch) {
                const subject = subjectById.get(subjectId);
                const characters = subject?.data.characters?.trim();
                if (subject?.data.hidden_at || !characters) continue;
                subjectsToTokenize.push({ subjectId, characters });
            }

            if (subjectsToTokenize.length) {
                await ts.yomitan.tokenizeBulk(subjectsToTokenize.map((subject) => subject.characters));
                for (const { subjectId, characters } of subjectsToTokenize) {
                    const tokens = new Set<string>();
                    const tokenizeRes = await ts.yomitan.tokenize(characters);
                    ts.yomitan.verifyTokenizeResult(characters, tokenizeRes);
                    for (const tokenParts of tokenizeRes) {
                        const token = tokenParts
                            .map((part) => part.text)
                            .join('')
                            .trim();
                        if (!HAS_LETTER_REGEX.test(token)) continue;
                        tokens.add(token);
                    }
                    for (const token of tokens) {
                        const subjectIds = newSubjectIdsByToken.get(token);
                        if (subjectIds) subjectIds.add(subjectId);
                        else newSubjectIdsByToken.set(token, new Set([subjectId]));
                    }
                }
            }

            const affectedTokens = new Set([
                ...existingRecords.map((record) => record.token),
                ...newSubjectIdsByToken.keys(),
            ]);
            const existingRecordByToken = await _getFromSourceBulk(
                db,
                profile,
                track,
                DictionaryTokenSource.WANIKANI,
                Array.from(affectedTokens)
            );
            const records: DictionaryTokenRecord[] = [];
            for (const token of affectedTokens) {
                const existingRecord = existingRecordByToken.get(token);
                const subjectIds = new Set(existingRecord?.cardIds.filter((id) => !batchSubjectIds.has(id)) ?? []);
                for (const subjectId of newSubjectIdsByToken.get(token) ?? []) subjectIds.add(subjectId);
                if (!subjectIds.size) {
                    importedTokens.delete(token);
                    continue;
                }

                const lemmas = (await ts.yomitan.lemmatize(token)) ?? [];
                if (!lemmas.length) {
                    importedTokens.delete(token);
                    continue; // Not a valid dictionary entry
                }

                importedTokens.add(token);
                records.push({
                    profile,
                    track,
                    source: DictionaryTokenSource.WANIKANI,
                    token,
                    status: waniKaniTokenStatus,
                    lemmas,
                    states: existingRecord?.states ?? [],
                    cardIds: Array.from(subjectIds).sort((lhs, rhs) => lhs - rhs),
                });
            }
            ts.yomitan.resetCache();

            const batchModifiedTokens = new Set<string>();
            if (existingRecords.length || records.length) {
                await _saveWaniKaniTokenBatchForDB(
                    db,
                    profile,
                    track,
                    existingRecords,
                    records,
                    buildId,
                    activeTracks,
                    batchModifiedTokens
                );
                for (const token of batchModifiedTokens) modifiedTokens.add(token);
            }

            progress.current += batch.length;
            await _updateBuildWaniKaniCacheProgress(
                db,
                buildId,
                activeTracks,
                track,
                progress,
                Array.from(batchModifiedTokens),
                statusUpdates
            );
        },
        { batchSize: 100 }
    );

    return importedTokens;
}

/**
 * There are five scenarios where WaniKani tokens need to be deleted:
 * 1. The WaniKani-dependent settings changed (handled by clearTokens/clearResources)
 * 2. A WaniKani reset was detected (handled by clearTokens/clearResources)
 * 3. An assignment was hidden or moved to a token-ineligible state (handled by affectedSubjectIds)
 * 4. A subject was hidden or its characters no longer tokenize the same way (handled by affectedSubjectIds)
 * 5. Based on track settings such as no WaniKani token (handled by tracksClearedWithoutBuild)
 */
async function _saveWaniKaniTokenBatchForDB(
    db: _DictionaryDatabase,
    profile: string,
    track: number,
    existingRecords: DictionaryTokenRecord[],
    records: DictionaryTokenRecord[],
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    modifiedTokens: Set<string>
): Promise<void> {
    for (const record of existingRecords) {
        modifiedTokens.add(record.token);
        for (const lemma of record.lemmas) modifiedTokens.add(lemma);
    }
    for (const record of records) {
        modifiedTokens.add(record.token);
        for (const lemma of record.lemmas) modifiedTokens.add(lemma);
    }

    await db.transaction('rw', db.tokens, db.meta, async () => {
        await _buildIdHealthCheck(db, buildId, 'waniKani', activeTracks);
        if (existingRecords.length) {
            await db.tokens.bulkDelete(
                existingRecords.map((record) => [record.token, record.source, record.track, record.profile])
            );
        }
        await _saveRecordBulk(db, records);
        await _gatherModifiedTokensForTrack(db, profile, track, modifiedTokens);
    });
}

async function _saveWaniKaniTrackMetadataForDB(
    db: _DictionaryDatabase,
    profile: string,
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    trackStates: WaniKaniTrackStatesForDB
): Promise<void> {
    await db.transaction('rw', db.meta, async () => {
        await _buildIdHealthCheck(db, buildId, 'waniKani', activeTracks);
        for (const [track, ts] of trackStates.entries()) {
            const key: DictionaryMetaKey = [profile, track];
            const trackMeta = await db.meta.get(key);
            if (!trackMeta) continue;
            await db.meta.update(key, {
                waniKaniMeta: {
                    ...trackMeta.waniKaniMeta,
                    settings: ts.settings,
                    dataUpdatedAt: ts.dataUpdatedAt,
                },
            });
        }
    });
}
