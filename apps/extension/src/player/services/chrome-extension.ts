import {
    AsbPlayerCommand,
    AsbPlayerToVideoCommandV2,
    CardModel,
    Message,
    MessageWithId,
    ToggleSidePanelMessage,
    PublishCardMessage,
    VideoTabModel,
    AsbplayerHeartbeatMessage,
    RequestSubtitlesFromAppMessage,
    RequestSubtitlesResponse,
    LocalSubtitlesResponseMessage,
    LoadSubtitlesMessage,
    RequestCopyHistoryMessage,
    RequestCopyHistoryResponse,
    DeleteCopyHistoryMessage,
    CopyHistoryItem,
    SaveCopyHistoryMessage,
    ClearCopyHistoryMessage,
    CardUpdatedDialogMessage,
    CardExportedDialogMessage,
    SaveTokenLocalFromAppMessage,
    SidePanelLocation,
} from '@/lib';
import { buildSubtitleTracks } from '@/lib/util';
import { ApplyStrategy, TokenState, TokenStatus } from '@/lib/settings';
import { v4 as uuidv4 } from 'uuid';
import gt from 'semver/functions/gt';
import { ExtensionData } from './extension/ExtensionData';
import { id } from './extension/messages';
export { type ExtensionMessage } from './extension/messages';

export default class ChromeExtension extends ExtensionData {
    get id() {
        return id;
    }

    setSubtitleTracks(subtitles: { track: number }[], subtitleFileNames: string[]) {
        this.subtitleTracks = buildSubtitleTracks(subtitles, subtitleFileNames);
    }

    startHeartbeat() {
        if (!this.installed) {
            return;
        }

        if (this.heartbeatInterval !== undefined) {
            clearInterval(this.heartbeatInterval);
            this.heartbeatInterval = undefined;
        }

        if (this.videoPlayer) {
            if (gt(this.version, '0.23.0')) {
                this._sendHeartbeat(true, this.loadedSubtitles, undefined);
                this.heartbeatInterval = setInterval(
                    () => this._sendHeartbeat(true, this.loadedSubtitles, this.syncedVideoElement),
                    1000
                );
            }
        } else {
            this._sendHeartbeat(false, this.loadedSubtitles, this.syncedVideoElement);
            this.heartbeatInterval = setInterval(
                () => this._sendHeartbeat(false, this.loadedSubtitles, this.syncedVideoElement),
                1000
            );
        }
    }

    private _sendHeartbeat(
        fromVideoPlayer: boolean,
        loadedSubtitles: boolean,
        syncedVideoElement: VideoTabModel | undefined
    ) {
        const message: AsbplayerHeartbeatMessage = {
            command: 'heartbeat',
            id: id,
            receivedTabs: fromVideoPlayer ? [] : this.tabs,
            videoPlayer: fromVideoPlayer,
            sidePanel: this.sidePanel,
            sidePanelAppRequestedLocation: this.sidePanelAppRequestedLocation,
            loadedSubtitles,
            subtitleTracks: this.subtitleTracks,
            syncedVideoElement,
        };
        window.postMessage({
            sender: 'asbplayerv2',
            message,
        });
    }

    openShortcuts() {
        window.postMessage({
            sender: 'asbplayerv2',
            message: {
                command: 'open-extension-shortcuts',
            },
        });
    }

    sendMessageToVideoElement(message: Message, tabId: number, src: string, callback?: (response: any) => void) {
        let command: AsbPlayerToVideoCommandV2<Message> | AsbPlayerToVideoCommandV2<MessageWithId>;

        if (callback === undefined) {
            command = {
                sender: 'asbplayerv2',
                message,
                tabId: tabId,
                src: src,
            };
            window.postMessage(command);
        } else {
            const messageId = uuidv4();
            command = {
                sender: 'asbplayerv2',
                message: { ...message, messageId },
                tabId: tabId,
                src: src,
            };
            window.postMessage(command);
            this._createResponsePromise(messageId).then(callback);
        }
    }

    toggleSidePanel(location?: SidePanelLocation) {
        const command: AsbPlayerCommand<ToggleSidePanelMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'toggle-side-panel',
                location,
            },
        };
        window.postMessage(command);
    }

    publishCard(card: CardModel) {
        const command: AsbPlayerCommand<PublishCardMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'publish-card',
                ...card,
            },
        };
        window.postMessage(command);
    }

    cardUpdatedDialog(tabId: number, src: string) {
        const command: AsbPlayerToVideoCommandV2<CardUpdatedDialogMessage> = {
            sender: 'asbplayerv2',
            tabId,
            src,
            message: {
                command: 'card-updated-dialog',
            },
        };
        window.postMessage(command);
    }

    cardExportedDialog(tabId: number, src: string) {
        const command: AsbPlayerToVideoCommandV2<CardExportedDialogMessage> = {
            sender: 'asbplayerv2',
            tabId,
            src,
            message: {
                command: 'card-exported-dialog',
            },
        };
        window.postMessage(command);
    }

    requestSubtitles(tabId: number, src: string) {
        const messageId = uuidv4();
        const command: AsbPlayerToVideoCommandV2<RequestSubtitlesFromAppMessage> = {
            sender: 'asbplayerv2',
            tabId,
            src,
            message: {
                command: 'request-subtitles',
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    sendSubtitles(messageId: string, response: RequestSubtitlesResponse) {
        const command: AsbPlayerCommand<LocalSubtitlesResponseMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'local-subtitles-response',
                messageId,
                response,
            },
        };
        window.postMessage(command);
    }

    saveTokenLocal(
        tabId: number,
        src: string,
        track: number,
        token: string,
        status: TokenStatus | null,
        states: TokenState[],
        applyStates: ApplyStrategy
    ) {
        const messageId = uuidv4();
        const command: AsbPlayerToVideoCommandV2<SaveTokenLocalFromAppMessage> = {
            sender: 'asbplayerv2',
            tabId,
            src,
            message: {
                command: 'save-token-local',
                track,
                token,
                status,
                states,
                applyStates,
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId);
    }

    requestCopyHistory(count: number) {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<RequestCopyHistoryMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'request-copy-history',
                count,
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId) as Promise<RequestCopyHistoryResponse>;
    }

    deleteCopyHistory(id: string) {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<DeleteCopyHistoryMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'delete-copy-history',
                ids: [id],
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId) as Promise<void>;
    }

    saveCopyHistory(copyHistoryItem: CopyHistoryItem) {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<SaveCopyHistoryMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'save-copy-history',
                copyHistoryItems: [copyHistoryItem],
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId) as Promise<void>;
    }

    clearCopyHistory() {
        const messageId = uuidv4();
        const command: AsbPlayerCommand<ClearCopyHistoryMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'clear-copy-history',
                messageId,
            },
        };
        window.postMessage(command);
        return this._createResponsePromise(messageId) as Promise<void>;
    }

    loadSubtitles(tabId: number, src: string) {
        const command: AsbPlayerToVideoCommandV2<LoadSubtitlesMessage> = {
            sender: 'asbplayerv2',
            tabId,
            src,
            message: { command: 'load-subtitles', fromAsbplayerId: id },
        };
        window.postMessage(command);
    }
}
