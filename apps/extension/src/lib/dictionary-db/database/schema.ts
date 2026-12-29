import { DictionaryTokenSource, DictionaryTrack, TokenState, TokenStatus } from '@/lib/settings';
import { WaniKaniAssignment, WaniKaniSpacedRepetitionSystem, WaniKaniSubject } from '@/lib/wanikani';
import { Yomitan } from '@/lib/yomitan/yomitan';
import Dexie from 'dexie';
import { CardInfo } from '@/lib/anki';

/**
 * This file only contains the public interface functions and types.
 * Functions/types with a leading underscore are considered private to the db and its pipelines/helper functions, even if exported.
 *
 * IMPORTANT: You cannot use runtime exports (e.g functions) from this file freely in the rest of the codebase as it will prevent
 * the extension from building correctly if it eventually gets compiled into a content script.
 */

export const BUILD_MIN_EXPIRATION_MS = 5 * 60 * 1000; // 5 minutes

/**
 * This gives a better user experience so they are free to switch between tracks long term
 * without any headaches. If in the future per track local tokens are desired as a new option,
 * then -1 would simply become the fallback and represent trackless tokens.
 */
export const LOCAL_TOKEN_TRACK = -1; // null cannot be used in Dexie indexes

export interface AnkiMeta {
    lastBuildStartedAt: number;
    lastBuildExpiresAt: number;
    buildId: string | null;
    settings: string | null;
}

export interface WaniKaniDataUpdatedAt {
    assignments?: string;
    subjects?: string;
    resets?: string;
    spacedRepetitionSystems?: string;
}

export interface WaniKaniMeta {
    lastBuildStartedAt: number;
    lastBuildExpiresAt: number;
    buildId: string | null;
    settings: string | null;
    dataUpdatedAt: WaniKaniDataUpdatedAt;
    spacedRepetitionSystems: WaniKaniSpacedRepetitionSystem[];
}

export type AnkiMetaBuildChanges = Partial<AnkiMeta>;
export type WaniKaniMetaBuildChanges = Partial<WaniKaniMeta>;

export type DictionaryMetaKey = [string, number];
export type DictionaryBuildIdSlot = 'anki' | 'waniKani';
export interface DictionaryMetaRecord {
    profile: string;
    track: number;
    ankiMeta: AnkiMeta;
    waniKaniMeta: WaniKaniMeta;
}

export type DictionaryTokenKey = [string, DictionaryTokenSource, number, string];
export interface DictionaryTokenRecord {
    profile: string;
    track: number;
    source: DictionaryTokenSource;
    token: string;
    status: TokenStatus | null;
    lemmas: string[];
    states: TokenState[];
    cardIds: number[]; // externalIds: used to match tokens with Anki cards or WaniKani subjects (and any future external sources)
}

export interface DictionaryLocalTokenInput {
    token: string;
    status: TokenStatus | null;
    lemmas: string[];
    states: TokenState[];
}

export type DictionaryAnkiCardKey = [number, number, string];
export type CardInfoForDB = Pick<CardInfo, 'deckName' | 'modelName' | 'due'>;
export interface DictionaryAnkiCardRecord {
    profile: string;
    track: number;
    cardId: number;
    noteId: number;
    modifiedAt: number;
    status: TokenStatus;
    suspended: boolean;
    data?: CardInfoForDB;
}
export interface _DictionaryAnkiCardRecord extends DictionaryAnkiCardRecord {
    data: CardInfoForDB;
}

export type DictionaryWaniKaniSubjectKey = [number, number, string];
export type WaniKaniSubjectDataForDB = Pick<
    WaniKaniSubject['data'],
    'characters' | 'hidden_at' | 'level' | 'spaced_repetition_system_id'
>;
export interface DictionaryWaniKaniSubjectRecord {
    profile: string;
    track: number;
    subjectId: number;
    data: WaniKaniSubjectDataForDB;
}

export type DictionaryWaniKaniAssignmentKey = [number, number, string];
export type WaniKaniAssignmentDataForDB = Pick<WaniKaniAssignment['data'], 'srs_stage' | 'hidden' | 'available_at'>;
export interface DictionaryWaniKaniAssignmentRecord {
    profile: string;
    track: number;
    assignmentId: number;
    subjectId: number;
    data: WaniKaniAssignmentDataForDB;
}

export type _DictionaryDatabase = DictionaryDatabase;
export class DictionaryDatabase extends Dexie {
    meta!: Dexie.Table<DictionaryMetaRecord, DictionaryMetaKey>;
    tokens!: Dexie.Table<DictionaryTokenRecord, DictionaryTokenKey>;
    ankiCards!: Dexie.Table<_DictionaryAnkiCardRecord, DictionaryAnkiCardKey>;
    waniKaniSubjects!: Dexie.Table<DictionaryWaniKaniSubjectRecord, DictionaryWaniKaniSubjectKey>;
    waniKaniAssignments!: Dexie.Table<DictionaryWaniKaniAssignmentRecord, DictionaryWaniKaniAssignmentKey>;

    constructor() {
        super('DictionaryDatabase');
        this.version(1).stores({
            meta: '[profile+track]',
            tokens: '[token+source+track+profile],[profile+token],*lemmas,*cardIds',
            ankiCards: '[cardId+track+profile],[profile+noteId]',
        });
        this.version(2)
            .stores({
                waniKaniSubjects: '[subjectId+track+profile],[profile+track]',
                waniKaniAssignments: '[assignmentId+track+profile],[subjectId+track+profile],[profile+track]',
            })
            .upgrade((tx) => {
                return tx
                    .table('meta')
                    .toCollection()
                    .modify((meta) => {
                        meta.ankiMeta = {
                            lastBuildStartedAt: meta.lastBuildStartedAt ?? 0,
                            lastBuildExpiresAt: meta.lastBuildExpiresAt ?? 0,
                            buildId: meta.buildId ?? null,
                            settings: null, // Force a rebuild since we added fields to DictionaryAnkiCardRecord
                        };
                        meta.waniKaniMeta = {
                            lastBuildStartedAt: 0,
                            lastBuildExpiresAt: 0,
                            buildId: null,
                            settings: null,
                            dataUpdatedAt: {},
                            spacedRepetitionSystems: [],
                        };
                        delete meta.lastBuildStartedAt;
                        delete meta.lastBuildExpiresAt;
                        delete meta.buildId;
                        delete meta.settings;
                    });
            });
    }
}

export interface TrackStateForDB {
    dt: DictionaryTrack;
    yomitan: Yomitan;
}

export interface WaniKaniTokenStatusInfo {
    subjectId: number;
    subjectLevel: number;
    assignmentId: number | undefined;
    availableAt: string | null | undefined;
}

export interface TokenStatusInfo {
    cardId?: number;
    waniKani?: WaniKaniTokenStatusInfo;
    status: TokenStatus;
    suspended: boolean;
}

export interface TokenResults {
    [token: string]: {
        source: DictionaryTokenSource;
        statuses: TokenStatusInfo[];
        externalCandidateStatuses?: TokenStatusInfo[]; // Necessary to allow all ids for stats lookup since pick the best external word source
        states: TokenState[];
    };
}

export interface LemmaResults {
    [lemma: string]: {
        token: string;
        source: DictionaryTokenSource;
        statuses: TokenStatusInfo[];
        externalCandidateStatuses?: TokenStatusInfo[]; // Necessary to allow all ids for stats lookup since pick the best external word source
        states: TokenState[];
    }[];
}

export interface DictionarySaveRecordLocalResult {
    savedTokens: DictionaryTokenKey[];
    deletedTokens: DictionaryTokenKey[];
}

export interface DictionaryImportRecordLocalResult {
    importedTokens: DictionaryTokenKey[];
}

export interface DictionaryExportRecordLocalResult {
    exportedRecords: Partial<DictionaryTokenRecord>[];
}

export interface DictionaryDeleteRecordLocalResult {
    deletedTokens: DictionaryTokenKey[];
}

export interface DictionaryDeleteProfileResult {
    deletedMetas: DictionaryMetaKey[];
    deletedTokens: DictionaryTokenKey[];
    deletedAnkiCards: DictionaryAnkiCardKey[];
    deletedWaniKaniSubjects: DictionaryWaniKaniSubjectKey[];
    deletedWaniKaniAssignments: DictionaryWaniKaniAssignmentKey[];
}

export type DictionaryAnkiCardRecordsByTrack = Record<number, Record<number, DictionaryAnkiCardRecord>>;
export type DictionaryWaniKaniSubjectRecordsByTrack = Record<number, Record<number, DictionaryWaniKaniSubjectRecord>>;
export interface DictionaryWaniKaniAssignmentRecordWithStatus extends DictionaryWaniKaniAssignmentRecord {
    status: TokenStatus;
}
export type DictionaryWaniKaniAssignmentRecordsByTrack = Record<
    number,
    Record<number, DictionaryWaniKaniAssignmentRecordWithStatus>
>;

export interface DictionaryRecordsResult {
    tokenRecords: DictionaryTokenRecord[];
    ankiCardRecords: DictionaryAnkiCardRecordsByTrack;
    waniKaniSubjectRecords?: DictionaryWaniKaniSubjectRecordsByTrack;
    waniKaniAssignmentRecords?: DictionaryWaniKaniAssignmentRecordsByTrack;
}

export interface DictionaryRecordUpdateInput {
    tokenKey: DictionaryTokenKey;
    status: TokenStatus;
    states: TokenState[];
}

export interface DictionaryRecordUpdateResult {
    savedTokens: DictionaryTokenKey[];
    deletedTokens: DictionaryTokenKey[];
}

export interface DictionaryRecordDeleteResult {
    deletedTokens: DictionaryTokenKey[];
}
