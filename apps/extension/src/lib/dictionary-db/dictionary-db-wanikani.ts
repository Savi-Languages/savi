import {
    DictionaryBuildWaniKaniCacheStart,
    DictionaryBuildWaniKaniCacheState,
    DictionaryBuildWaniKaniCacheStateError as DictionaryBuildWaniKaniCacheError,
    DictionaryBuildWaniKaniCacheStateErrorCode,
    DictionaryBuildWaniKaniCacheStateType,
} from '@/lib';
import { AsbplayerSettings, dictionaryStatusCollectionEnabled } from '@/lib/settings';
import { WaniKani, WaniKaniApiError } from '@/lib/wanikani';
import { Yomitan } from '@/lib/yomitan/yomitan';
import { v4 as uuidv4 } from 'uuid';
import {
    _DictionaryDatabase,
    _buildIdExpiration,
    _buildIdHealthCheck,
    _clearBuildIds,
    DictionaryMetaKey,
    _ensureBuildId,
    _gatherModifiedTokensForTrack,
    _newWaniKaniMeta,
    WaniKaniDataUpdatedAt,
    WaniKaniMetaBuildChanges,
} from '@/lib/dictionary-db';
import {
    type ModifiedTokensByTrack,
    type WaniKaniTrackStatesForDB,
    _modifiedTokensArrayForTrack,
    type WaniKaniCacheSettingsDependencies,
    _mergeWaniKaniSpaceRepetitionSystems,
    _waniKaniAssignmentRecord,
    _waniKaniSubjectRecord,
    type WaniKaniTrackStats,
    _deleteWaniKaniTokensForTracks,
    _deleteWaniKaniResourcesForTracks,
    _publishWaniKaniTrackStats,
    _publishWaniKaniTrackErrors,
} from './wanikani/resources';
import { _processWaniKaniTracks } from './wanikani/tracks';

export async function buildWaniKaniCachePipeline(
    db: _DictionaryDatabase,
    profile: string,
    settings: AsbplayerSettings,
    statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void
): Promise<void> {
    const modifiedTokensByTrack: ModifiedTokensByTrack = new Map();
    const buildId = uuidv4();
    const buildTs = Date.now();
    const activeTracks: DictionaryMetaKey[] = [];
    const tracksWithStatus = new Set<number>();
    let currentTrack: number | undefined;
    let shouldClearBuildIds = true;

    try {
        const trackStates: WaniKaniTrackStatesForDB = new Map();
        const tokenlessMetaUpdates: { key: DictionaryMetaKey; changes: WaniKaniMetaBuildChanges }[] = [];
        const tracksWithClearedData = new Set<number>();
        const tracksClearedWithoutBuild = new Set<number>();

        for (const [track, dt] of settings.dictionaryTracks.entries()) {
            currentTrack = track;
            const key: DictionaryMetaKey = [profile, track];
            let prevWaniKaniMeta = _newWaniKaniMeta();
            const existingBuild = await db.transaction('rw', db.meta, async () => {
                if (await _ensureBuildId(db, key, buildId, 'waniKani', { mode: 'claim', buildTs })) {
                    prevWaniKaniMeta = (await db.meta.get(key))!.waniKaniMeta;
                    return;
                }
                return db.meta.where('[profile+track]').equals(key).first();
            });
            if (existingBuild !== undefined) {
                const expiration = _buildIdExpiration(existingBuild, 'waniKani');
                console.error(`Build already in progress - expires at ${expiration}`);
                statusUpdates({
                    type: DictionaryBuildWaniKaniCacheStateType.error,
                    body: {
                        code: DictionaryBuildWaniKaniCacheStateErrorCode.concurrentBuild,
                        track,
                        modifiedTokens: _modifiedTokensArrayForTrack(modifiedTokensByTrack, track),
                        data: { expiration },
                    } as DictionaryBuildWaniKaniCacheError,
                });
                return; // Since we set the buildId for all tracks regardless of enabled status, concurrent builds are prevented
            }
            activeTracks.push(key);
            if (!dictionaryStatusCollectionEnabled(dt, { includeStates: false })) continue; // Keep cache but don't update it TODO: Clear tracks that have been disabled for a while from db?
            tracksWithStatus.add(track);

            statusUpdates({
                type: DictionaryBuildWaniKaniCacheStateType.start,
                body: { buildTimestamp: buildTs, track } as DictionaryBuildWaniKaniCacheStart,
            });

            const currSettings: WaniKaniCacheSettingsDependencies = {
                dictionaryYomitanUrl: dt.dictionaryYomitanUrl,
                dictionaryYomitanParser: dt.dictionaryYomitanParser,
                dictionaryYomitanScanLength: dt.dictionaryYomitanScanLength,
                dictionaryWaniKaniApiToken: dt.dictionaryWaniKaniApiToken.trim(),
            };
            if (!currSettings.dictionaryWaniKaniApiToken) {
                tracksWithClearedData.add(track);
                tracksClearedWithoutBuild.add(track);
                tokenlessMetaUpdates.push({
                    key,
                    changes: { settings: null, dataUpdatedAt: {}, spacedRepetitionSystems: [] },
                });
                continue; // Explicitly clear cache for no WaniKani token
            }

            const yomitan = new Yomitan(dt);
            try {
                await yomitan.version();
            } catch (e) {
                console.error(e);
                statusUpdates({
                    type: DictionaryBuildWaniKaniCacheStateType.error,
                    body: {
                        code: DictionaryBuildWaniKaniCacheStateErrorCode.noYomitan,
                        msg: e instanceof Error ? e.message : String(e),
                        track,
                        modifiedTokens: _modifiedTokensArrayForTrack(modifiedTokensByTrack, track),
                    } as DictionaryBuildWaniKaniCacheError,
                });
                return;
            }

            try {
                const currSettingsStr = JSON.stringify(currSettings);
                const settingsChanged = currSettingsStr !== prevWaniKaniMeta.settings;
                let dataUpdatedAt: WaniKaniDataUpdatedAt = settingsChanged ? {} : { ...prevWaniKaniMeta.dataUpdatedAt };
                let clearTokens = settingsChanged;
                let clearResources = settingsChanged;
                const waniKani = new WaniKani(currSettings.dictionaryWaniKaniApiToken); // We only perform work based on changes since the last build using updateAfter

                const resetResponse = await waniKani.resets({ updatedAfter: dataUpdatedAt.resets }); // Resets clear the cache like settings changes regardless if they were confirmed
                if (resetResponse.totalCount) {
                    dataUpdatedAt = {
                        ...dataUpdatedAt,
                        assignments: undefined,
                        subjects: undefined,
                        spacedRepetitionSystems: undefined,
                    };
                    clearTokens = true;
                    clearResources = true;
                }
                dataUpdatedAt = {
                    ...dataUpdatedAt,
                    resets: resetResponse.dataUpdatedAt ?? dataUpdatedAt.resets,
                };

                const spacedRepetitionSystemsResponse = await waniKani.spacedRepetitionSystems({
                    updatedAfter: dataUpdatedAt.spacedRepetitionSystems,
                });
                const spacedRepetitionSystems = _mergeWaniKaniSpaceRepetitionSystems(
                    clearResources ? [] : prevWaniKaniMeta.spacedRepetitionSystems,
                    spacedRepetitionSystemsResponse.data
                );
                const spacedRepetitionSystemsChanged = spacedRepetitionSystemsResponse.data.length > 0;
                dataUpdatedAt = {
                    ...dataUpdatedAt,
                    spacedRepetitionSystems:
                        spacedRepetitionSystemsResponse.dataUpdatedAt ?? dataUpdatedAt.spacedRepetitionSystems,
                };

                const { existingSubjectIds, hasAssignmentCache, hasSubjectCache } = clearResources
                    ? { existingSubjectIds: new Set<number>(), hasAssignmentCache: false, hasSubjectCache: false }
                    : await db
                          .transaction('r', db.waniKaniSubjects, db.waniKaniAssignments, () =>
                              Promise.all([
                                  db.waniKaniSubjects.where('[profile+track]').equals([profile, track]).toArray(),
                                  db.waniKaniAssignments.where('[profile+track]').equals([profile, track]).toArray(),
                              ])
                          )
                          .then(([subjects, assignments]) => ({
                              existingSubjectIds: new Set([
                                  ...subjects.map((subject) => subject.subjectId),
                                  ...assignments.map((a) => a.subjectId),
                              ]),
                              hasAssignmentCache: assignments.length > 0,
                              hasSubjectCache: subjects.length > 0,
                          }));

                const assignmentsResponse = await waniKani.assignments({
                    subjectTypes: ['vocabulary', 'kana_vocabulary'],
                    updatedAfter: hasAssignmentCache ? dataUpdatedAt.assignments : undefined,
                });
                const subjectsResponse = await waniKani.subjects({
                    types: ['vocabulary', 'kana_vocabulary'],
                    updatedAfter: hasSubjectCache ? dataUpdatedAt.subjects : undefined,
                });

                const responseSubjectIds = new Set([
                    ...assignmentsResponse.data.map((assignment) => assignment.data.subject_id),
                    ...subjectsResponse.data.map((subject) => subject.id),
                ]);
                const affectedSubjectIds =
                    clearTokens || spacedRepetitionSystemsChanged
                        ? new Set([...existingSubjectIds, ...responseSubjectIds])
                        : responseSubjectIds;
                dataUpdatedAt = {
                    ...dataUpdatedAt,
                    assignments: assignmentsResponse.dataUpdatedAt ?? dataUpdatedAt.assignments,
                    subjects: subjectsResponse.dataUpdatedAt ?? dataUpdatedAt.subjects,
                };

                trackStates.set(track, {
                    dt,
                    yomitan,
                    assignmentsToPut: assignmentsResponse.data.map((assignment) =>
                        _waniKaniAssignmentRecord(profile, track, assignment)
                    ),
                    subjectsToPut: subjectsResponse.data.map((subject) =>
                        _waniKaniSubjectRecord(profile, track, subject)
                    ),
                    spacedRepetitionSystems,
                    numFetchedAssignments: assignmentsResponse.data.length,
                    numFetchedSubjects: subjectsResponse.data.length,
                    affectedSubjectIds,
                    clearTokens,
                    clearResources,
                    settings: currSettingsStr,
                    dataUpdatedAt,
                });
                if (clearTokens || clearResources) tracksWithClearedData.add(track);
            } catch (e) {
                console.error(e);
                statusUpdates({
                    type: DictionaryBuildWaniKaniCacheStateType.error,
                    body: {
                        code:
                            e instanceof WaniKaniApiError && e.status === 401
                                ? DictionaryBuildWaniKaniCacheStateErrorCode.invalidWaniKaniToken
                                : DictionaryBuildWaniKaniCacheStateErrorCode.failedToBuild,
                        msg: e instanceof Error ? e.message : String(e),
                        track,
                        modifiedTokens: _modifiedTokensArrayForTrack(modifiedTokensByTrack, track),
                    } as DictionaryBuildWaniKaniCacheError,
                });
                return;
            }
        }

        const trackStats: WaniKaniTrackStats[] = [];
        for (const [track, ts] of trackStates.entries()) {
            trackStats.push({
                track,
                numFetchedAssignments: ts.numFetchedAssignments,
                numFetchedSubjects: ts.numFetchedSubjects,
                isTokensCleared: tracksWithClearedData.has(track),
            });
        }
        for (const track of tracksClearedWithoutBuild) {
            if (!trackStates.has(track)) trackStats.push({ track, isTokensCleared: true });
        }
        trackStats.sort((lhs, rhs) => lhs.track - rhs.track);

        if (trackStates.size || tracksClearedWithoutBuild.size || tokenlessMetaUpdates.length) {
            const tracksWithTokensToClear = new Set([
                ...tracksClearedWithoutBuild,
                ...Array.from(trackStates.entries())
                    .filter(([, ts]) => ts.clearTokens)
                    .map(([track]) => track),
            ]);
            const tracksWithResourcesToClear = new Set([
                ...tracksClearedWithoutBuild,
                ...Array.from(trackStates.entries())
                    .filter(([, ts]) => ts.clearResources)
                    .map(([track]) => track),
            ]);
            await db.transaction('rw', db.meta, db.tokens, db.waniKaniSubjects, db.waniKaniAssignments, async () => {
                await _buildIdHealthCheck(db, buildId, 'waniKani', activeTracks);
                await _deleteWaniKaniTokensForTracks(db, profile, tracksWithTokensToClear, modifiedTokensByTrack);
                await _deleteWaniKaniResourcesForTracks(db, profile, tracksWithResourcesToClear);
                for (const { key, changes } of tokenlessMetaUpdates) {
                    const trackMeta = await db.meta.get(key);
                    if (!trackMeta) continue;
                    await db.meta.update(key, {
                        waniKaniMeta: {
                            ...trackMeta.waniKaniMeta,
                            ...changes,
                        },
                    });
                }
                for (const [track, ts] of trackStates.entries()) {
                    if (ts.subjectsToPut.length) await db.waniKaniSubjects.bulkPut(ts.subjectsToPut);
                    if (ts.assignmentsToPut.length) {
                        await db.waniKaniAssignments.bulkPut(ts.assignmentsToPut);
                    }
                    const key: DictionaryMetaKey = [profile, track];
                    const trackMeta = await db.meta.get(key);
                    if (!trackMeta) continue;
                    await db.meta.update(key, {
                        waniKaniMeta: {
                            ...trackMeta.waniKaniMeta,
                            spacedRepetitionSystems: ts.spacedRepetitionSystems,
                        },
                    });
                }
                for (const [track, modifiedTokens] of modifiedTokensByTrack.entries()) {
                    await _gatherModifiedTokensForTrack(db, profile, track, modifiedTokens);
                }
            });
            if (!trackStates.size) {
                _publishWaniKaniTrackStats(statusUpdates, buildTs, trackStats, modifiedTokensByTrack);
                return;
            }
        } else if (!trackStates.size) {
            return;
        }

        void _processWaniKaniTracks(
            db,
            profile,
            buildId,
            trackStates,
            trackStats,
            modifiedTokensByTrack,
            activeTracks,
            buildTs,
            statusUpdates
        );
        shouldClearBuildIds = false;

        _publishWaniKaniTrackStats(statusUpdates, buildTs, trackStats);
    } catch (e) {
        console.error(e);
        const errorTracks = tracksWithStatus.size ? tracksWithStatus : currentTrack === undefined ? [] : [currentTrack];
        _publishWaniKaniTrackErrors(statusUpdates, errorTracks, e, modifiedTokensByTrack);
    } finally {
        if (shouldClearBuildIds) await _clearBuildIds(db, activeTracks, buildId, 'waniKani');
    }
}
