import {
    AsbPlayerCommand,
    DictionaryRequestStatisticsGenerationMessage,
    DictionaryRequestStatisticsSnapshotMessage,
    DictionaryRequestStatisticsMineSentencesMessage,
    DictionaryRequestStatisticsSeekMessage,
    DictionaryStatisticsMessage,
    GetSettingsMessage,
    SetSettingsMessage,
    GetActiveProfileMessage,
    SetActiveProfileMessage,
    GetProfilesMessage,
    AddProfileMessage,
    RemoveProfileMessage,
    SetGlobalStateMessage,
    GetGlobalStateMessage,
    DictionaryBuildAnkiCacheMessage,
    DictionaryBuildWaniKaniCacheMessage,
    DictionaryGetAllTokensMessage,
    DictionaryGetRecordsMessage,
    DictionaryGetBulkMessage,
    DictionaryGetByLemmaBulkMessage,
    DictionarySaveRecordLocalBulkMessage,
    DictionaryDeleteRecordLocalBulkMessage,
    DictionaryDeleteRecordsMessage,
    DictionaryDeleteProfileMessage,
    DictionaryExportRecordLocalBulkMessage,
    DictionaryImportRecordLocalBulkMessage,
    DictionaryUpdateRecordsMessage,
} from '@/lib';
import { DictionaryStatisticsSnapshot } from '@/lib/dictionary-statistics';
import {
    DictionaryLocalTokenInput,
    DictionaryTokenKey,
    DictionaryTokenRecord,
    DictionaryExportRecordLocalResult,
    DictionaryImportRecordLocalResult,
    LemmaResults,
    DictionarySaveRecordLocalResult,
    TokenResults,
    DictionaryDeleteRecordLocalResult,
    DictionaryDeleteProfileResult,
    DictionaryRecordDeleteResult,
    DictionaryRecordUpdateInput,
    DictionaryRecordUpdateResult,
    DictionaryRecordsResult,
} from '@/lib/dictionary-db';
import { ApplyStrategy, AsbplayerSettings, Profile } from '@/lib/settings';
import { GlobalState } from '@/lib/global-state';
import { v4 as uuidv4 } from 'uuid';
import { ExtensionSession } from './ExtensionSession';

export abstract class ExtensionData extends ExtensionSession {
    getSettings(keysAndDefaults: Partial<AsbplayerSettings>): Promise<Partial<AsbplayerSettings>> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<GetSettingsMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'get-settings',
                keysAndDefaults,
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    setSettings(settings: Partial<AsbplayerSettings>): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<SetSettingsMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'set-settings',
                settings,
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId).then(() => this.notifySettingsUpdated());
    }

    getGlobalState(): Promise<GlobalState> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<GetGlobalStateMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'get-global-state',
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    getSomeGlobalState<K extends keyof GlobalState>(keys: K[]): Promise<Pick<GlobalState, K>> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<GetGlobalStateMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'get-global-state',
                keys,
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    setGlobalState(state: Partial<GlobalState>): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<SetGlobalStateMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'set-global-state',
                state,
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    activeSettingsProfile(): Promise<Profile | undefined> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<GetActiveProfileMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'get-active-profile', messageId },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    setActiveSettingsProfile(name: string | undefined): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<SetActiveProfileMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'set-active-profile', name, messageId },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId).then(() => this.notifySettingsUpdated());
    }

    settingsProfiles(): Promise<Profile[]> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<GetProfilesMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'get-profiles', messageId },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    addSettingsProfile(name: string): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<AddProfileMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'add-profile', name, messageId },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    removeSettingsProfile(name: string): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<RemoveProfileMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'remove-profile', name, messageId },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    async dictionaryGetBulk(profile: string | undefined, track: number, tokens: string[]): Promise<TokenResults> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryGetBulkMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-get-bulk',
                profile,
                track,
                tokens,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryGetAllTokens(profile: string | undefined, track: number): Promise<TokenResults> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryGetAllTokensMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-get-all-tokens',
                profile,
                track,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryGetByLemmaBulk(
        profile: string | undefined,
        track: number,
        lemmas: string[]
    ): Promise<LemmaResults> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryGetByLemmaBulkMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-get-by-lemma-bulk',
                profile,
                track,
                lemmas,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionarySaveRecordLocalBulk(
        profile: string | undefined,
        localTokenInputs: DictionaryLocalTokenInput[],
        applyStates: ApplyStrategy
    ): Promise<DictionarySaveRecordLocalResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionarySaveRecordLocalBulkMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-save-record-local-bulk',
                profile,
                localTokenInputs,
                applyStates,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryDeleteRecordLocalBulk(
        profile: string | undefined,
        tokens: string[]
    ): Promise<DictionaryDeleteRecordLocalResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryDeleteRecordLocalBulkMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-delete-record-local-bulk',
                profile,
                tokens,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryDeleteProfile(profile: string): Promise<DictionaryDeleteProfileResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryDeleteProfileMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-delete-profile',
                profile,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryExportRecordLocalBulk(): Promise<DictionaryExportRecordLocalResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryExportRecordLocalBulkMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-export-record-local-bulk',
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryImportRecordLocalBulk(
        records: Partial<DictionaryTokenRecord>[],
        profiles: string[]
    ): Promise<DictionaryImportRecordLocalResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryImportRecordLocalBulkMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-import-record-local-bulk',
                records,
                profiles,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId);
    }

    async dictionaryGetRecords(
        profile: string | undefined,
        track: number | undefined
    ): Promise<DictionaryRecordsResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryGetRecordsMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-get-records',
                profile,
                track,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId, 60000); // Usually a few seconds
    }

    async dictionaryUpdateRecords(
        profile: string | undefined,
        updates: DictionaryRecordUpdateInput[],
        applyStates: ApplyStrategy
    ): Promise<DictionaryRecordUpdateResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryUpdateRecordsMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-update-records',
                profile,
                updates,
                applyStates,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId, 60000); // Usually a few seconds
    }

    async dictionaryDeleteRecords(
        profile: string | undefined,
        tokenKeys: DictionaryTokenKey[]
    ): Promise<DictionaryRecordDeleteResult> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryDeleteRecordsMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-delete-records',
                profile,
                tokenKeys,
                messageId,
            },
        };
        window.postMessage(command);
        return await this._createResponsePromise(messageId, 60000); // Usually a few seconds
    }

    buildAnkiCache(profile: string | undefined, settings?: AsbplayerSettings): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryBuildAnkiCacheMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-build-anki-cache',
                messageId,
                profile,
                ...(this.supportsDictionaryWaniKani ? {} : { settings }),
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId, 300000); // Usually <10s
    }

    buildWaniKaniCache(profile: string | undefined): Promise<void> {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DictionaryBuildWaniKaniCacheMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-build-wanikani-cache',
                messageId,
                profile,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId, 300000); // Usually <10s
    }

    publishStatisticsSnapshot(mediaId: string, snapshot?: DictionaryStatisticsSnapshot) {
        const command: AsbPlayerCommand<DictionaryStatisticsMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'dictionary-statistics', mediaId, snapshot },
        };
        window.postMessage(command);
    }

    requestStatisticsSnapshot(mediaId?: string) {
        const command: AsbPlayerCommand<DictionaryRequestStatisticsSnapshotMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'dictionary-request-statistics-snapshot', mediaId },
        };
        window.postMessage(command);
    }

    requestStatisticsGeneration(mediaId?: string) {
        const command: AsbPlayerCommand<DictionaryRequestStatisticsGenerationMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'dictionary-request-statistics-generation', mediaId },
        };
        window.postMessage(command);
    }

    requestStatisticsSeek(mediaId: string, timestamp: number) {
        const command: AsbPlayerCommand<DictionaryRequestStatisticsSeekMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'dictionary-request-statistics-seek',
                mediaId,
                timestamp,
            },
        };
        window.postMessage(command);
    }

    requestStatisticsMineSentences(mediaId: string, indexes: number[]) {
        const command: AsbPlayerCommand<DictionaryRequestStatisticsMineSentencesMessage> = {
            sender: 'asbplayerv2',
            message: { command: 'dictionary-request-statistics-mine-sentences', mediaId, indexes },
        };
        window.postMessage(command);
    }
}
