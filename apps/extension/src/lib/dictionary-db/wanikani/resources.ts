import {
    DictionaryBuildWaniKaniCacheProgress,
    DictionaryBuildWaniKaniCacheState,
    DictionaryBuildWaniKaniCacheStateError as DictionaryBuildWaniKaniCacheError,
    DictionaryBuildWaniKaniCacheStateErrorCode,
    DictionaryBuildWaniKaniCacheStateType,
    DictionaryBuildWaniKaniCacheStats,
    Progress,
} from '@/lib';
import { DictionaryTokenSource } from '@/lib/settings';
import { WaniKaniAssignment, WaniKaniSpacedRepetitionSystem, WaniKaniSubject } from '@/lib/wanikani';
import {
    _DictionaryDatabase,
    BUILD_MIN_EXPIRATION_MS,
    _buildIdHealthCheck,
    DictionaryMetaKey,
    DictionaryWaniKaniAssignmentKey,
    DictionaryWaniKaniAssignmentRecord,
    DictionaryWaniKaniSubjectKey,
    DictionaryWaniKaniSubjectRecord,
    TrackStateForDB,
    WaniKaniDataUpdatedAt,
} from '@/lib/dictionary-db';

/**
 * If adding/removing fields here, add/remove the UI helperText in the settings tab.
 */
export interface WaniKaniCacheSettingsDependencies {
    version?: number; // Bump to force a cache rebuild when needed
    dictionaryYomitanUrl: string;
    dictionaryYomitanParser: string;
    dictionaryYomitanScanLength: number;
    dictionaryWaniKaniApiToken: string;
}

export interface WaniKaniTrackStateForDB extends TrackStateForDB {
    assignmentsToPut: DictionaryWaniKaniAssignmentRecord[];
    subjectsToPut: DictionaryWaniKaniSubjectRecord[];
    spacedRepetitionSystems: WaniKaniSpacedRepetitionSystem[];
    numFetchedAssignments: number;
    numFetchedSubjects: number;
    affectedSubjectIds: Set<number>;
    clearTokens: boolean;
    clearResources: boolean;
    settings: string;
    dataUpdatedAt: WaniKaniDataUpdatedAt;
}

export interface WaniKaniTrackStats {
    track: number;
    numFetchedAssignments?: number;
    numFetchedSubjects?: number;
    numImportedTokens?: number;
    isTokensCleared?: boolean;
}

export type WaniKaniTrackStatesForDB = Map<number, WaniKaniTrackStateForDB>;
export type ModifiedTokensByTrack = Map<number, Set<string>>;

export function _modifiedTokensForTrack(modifiedTokensByTrack: ModifiedTokensByTrack, track: number): Set<string> {
    let modifiedTokens = modifiedTokensByTrack.get(track);
    if (!modifiedTokens) {
        modifiedTokens = new Set();
        modifiedTokensByTrack.set(track, modifiedTokens);
    }
    return modifiedTokens;
}

export function _modifiedTokensArrayForTrack(modifiedTokensByTrack: ModifiedTokensByTrack, track: number): string[] {
    return Array.from(modifiedTokensByTrack.get(track) ?? []);
}

export async function _deleteWaniKaniTokensForTracks(
    db: _DictionaryDatabase,
    profile: string,
    tracks: Iterable<number>,
    modifiedTokensByTrack: ModifiedTokensByTrack
): Promise<void> {
    const trackSet = new Set(tracks);
    if (!trackSet.size) return;
    const existingRecords = await db.tokens
        .where('profile')
        .equals(profile)
        .filter((record) => record.source === DictionaryTokenSource.WANIKANI && trackSet.has(record.track))
        .toArray();
    for (const record of existingRecords) {
        const modifiedTokens = _modifiedTokensForTrack(modifiedTokensByTrack, record.track);
        modifiedTokens.add(record.token);
        for (const lemma of record.lemmas) modifiedTokens.add(lemma);
    }
    await db.tokens.bulkDelete(
        existingRecords.map((record) => [record.token, record.source, record.track, record.profile])
    );
}

export async function _deleteWaniKaniResourcesForTracks(
    db: _DictionaryDatabase,
    profile: string,
    tracks: Iterable<number>
): Promise<void> {
    const trackSet = new Set(tracks);
    if (!trackSet.size) return;
    const subjectKeys: DictionaryWaniKaniSubjectKey[] = [];
    const assignmentKeys: DictionaryWaniKaniAssignmentKey[] = [];
    for (const track of trackSet) {
        subjectKeys.push(
            ...(await db.waniKaniSubjects.where('[profile+track]').equals([profile, track]).primaryKeys())
        );
        assignmentKeys.push(
            ...(await db.waniKaniAssignments.where('[profile+track]').equals([profile, track]).primaryKeys())
        );
    }
    await Promise.all([db.waniKaniSubjects.bulkDelete(subjectKeys), db.waniKaniAssignments.bulkDelete(assignmentKeys)]);
}

export function _mergeWaniKaniSpaceRepetitionSystems(
    existing: WaniKaniSpacedRepetitionSystem[],
    updated: WaniKaniSpacedRepetitionSystem[]
): WaniKaniSpacedRepetitionSystem[] {
    const systemsById = new Map(existing.map((system) => [system.id, system]));
    for (const system of updated) systemsById.set(system.id, system);
    return Array.from(systemsById.values()).sort((lhs, rhs) => lhs.id - rhs.id);
}

export function _waniKaniAssignmentRecord(
    profile: string,
    track: number,
    assignment: WaniKaniAssignment
): DictionaryWaniKaniAssignmentRecord {
    return {
        profile,
        track,
        assignmentId: assignment.id,
        subjectId: assignment.data.subject_id,
        data: {
            srs_stage: assignment.data.srs_stage,
            hidden: assignment.data.hidden,
            available_at: assignment.data.available_at,
        },
    };
}

export function _waniKaniSubjectRecord(
    profile: string,
    track: number,
    subject: WaniKaniSubject
): DictionaryWaniKaniSubjectRecord {
    return {
        profile,
        track,
        subjectId: subject.id,
        data: {
            characters: subject.data.characters,
            hidden_at: subject.data.hidden_at,
            level: subject.data.level,
            spaced_repetition_system_id: subject.data.spaced_repetition_system_id,
        },
    };
}

export function _publishWaniKaniTrackStats(
    statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void,
    buildTs: number,
    trackStats: WaniKaniTrackStats[],
    modifiedTokensByTrack?: ModifiedTokensByTrack
): void {
    for (const stats of trackStats) {
        statusUpdates({
            type: DictionaryBuildWaniKaniCacheStateType.stats,
            body: {
                buildTimestamp: buildTs,
                track: stats.track,
                isTokensCleared: stats.isTokensCleared,
                numFetchedAssignments: stats.numFetchedAssignments,
                numFetchedSubjects: stats.numFetchedSubjects,
                numImportedTokens: stats.numImportedTokens,
                modifiedTokens: modifiedTokensByTrack
                    ? _modifiedTokensArrayForTrack(modifiedTokensByTrack, stats.track)
                    : undefined,
            } as DictionaryBuildWaniKaniCacheStats,
        });
    }
}

export function _publishWaniKaniTrackErrors(
    statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void,
    tracks: Iterable<number>,
    error: unknown,
    modifiedTokensByTrack: ModifiedTokensByTrack
): void {
    const msg = error instanceof Error ? error.message : String(error);
    for (const track of Array.from(new Set(tracks)).sort((lhs, rhs) => lhs - rhs)) {
        statusUpdates({
            type: DictionaryBuildWaniKaniCacheStateType.error,
            body: {
                track,
                msg,
                code: DictionaryBuildWaniKaniCacheStateErrorCode.failedToBuild,
                modifiedTokens: _modifiedTokensArrayForTrack(modifiedTokensByTrack, track),
            } as DictionaryBuildWaniKaniCacheError,
        });
    }
}

export async function _updateBuildWaniKaniCacheProgress(
    db: _DictionaryDatabase,
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    track: number,
    progress: Progress,
    modifiedTokens: string[],
    statusUpdates: (state: DictionaryBuildWaniKaniCacheState) => void
): Promise<void> {
    const rate = progress.current / (Date.now() - progress.startedAt);
    const eta = rate ? Math.ceil((progress.total - progress.current) / rate) : 0;
    await db.transaction('rw', db.meta, async () => {
        await _buildIdHealthCheck(db, buildId, 'waniKani', activeTracks);
        const lastBuildExpiresAt = Date.now() + Math.max(eta, BUILD_MIN_EXPIRATION_MS);
        for (const key of activeTracks) {
            const trackMeta = await db.meta.get(key);
            if (!trackMeta) continue;
            await db.meta.update(key, {
                waniKaniMeta: {
                    ...trackMeta.waniKaniMeta,
                    lastBuildExpiresAt,
                },
            });
        }
    });
    statusUpdates({
        type: DictionaryBuildWaniKaniCacheStateType.progress,
        body: {
            track,
            current: progress.current,
            total: progress.total,
            buildTimestamp: progress.startedAt,
            modifiedTokens,
        } as DictionaryBuildWaniKaniCacheProgress,
    });
}
