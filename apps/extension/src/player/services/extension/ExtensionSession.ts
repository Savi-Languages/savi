import {
    AsbPlayerCommand,
    AsbplayerInstance,
    ExtensionToAsbPlayerCommand,
    ExtensionToAsbPlayerCommandTabsCommand,
    Message,
    SettingsUpdatedMessage,
    VideoTabModel,
    SubtitleTrack,
    SidePanelLocation,
    AckTabsMessage,
    BrowserFeatures,
} from '@/lib';
import { PageSettings, SettingsFormPageConfig } from '@/lib/settings';
import gte from 'semver/functions/gte';
import { isFirefox } from '@/lib/browser-detection';
import { isMobile } from 'react-device-detect';
import { type ExtensionMessage, id } from './messages';

export abstract class ExtensionSession {
    readonly version: string;
    readonly extensionCommands: { [key: string]: string | undefined };
    readonly pageConfig?: { [K in keyof PageSettings]: SettingsFormPageConfig };
    readonly browserFeatures?: BrowserFeatures;

    tabs: VideoTabModel[] | undefined;
    asbplayers: AsbplayerInstance[] | undefined;
    installed: boolean;
    sidePanel: boolean;
    sidePanelAppRequestedLocation?: SidePanelLocation;
    videoPlayer: boolean | undefined;
    syncedVideoElement: VideoTabModel | undefined;
    loadedSubtitles: boolean = false;
    subtitleTracks: SubtitleTrack[] = [];

    private readonly windowEventListener: (event: MessageEvent) => void;
    private readonly _responseResolves: { [key: string]: (value: any) => void } = {};
    private onMessageCallbacks: Array<(message: ExtensionMessage) => void>;
    private onTabsCallbacks: Array<(tabs: VideoTabModel[]) => void>;
    protected heartbeatInterval?: NodeJS.Timeout;

    constructor(
        version?: string,
        extensionCommands?: { [key: string]: string | undefined },
        pageConfig?: { [K in keyof PageSettings]: SettingsFormPageConfig },
        browserFeatures?: BrowserFeatures
    ) {
        this.onMessageCallbacks = [];
        this.onTabsCallbacks = [];
        this.installed = version !== undefined;
        this.version = version ?? '';
        this.extensionCommands = extensionCommands ?? {};
        this.pageConfig = pageConfig;
        this.browserFeatures = browserFeatures;
        this.sidePanel = false;
        this.windowEventListener = (event: MessageEvent) => {
            if (event.source !== window) {
                return;
            }

            if (event.data.sender !== 'asbplayer-extension-to-player' || !event.data.message) {
                return;
            }

            if (event.data.asbplayerId && event.data.asbplayerId !== id) {
                return;
            }

            if (typeof event.data.message.messageId === 'string') {
                const messageId = event.data.message.messageId;

                if (messageId in this._responseResolves) {
                    this._responseResolves[messageId]?.(event.data.message.response);
                    delete this._responseResolves[messageId];
                }
            }

            if (event.data.message.command === 'tabs') {
                const tabsCommand = event.data as ExtensionToAsbPlayerCommandTabsCommand;
                this.tabs = tabsCommand.message.tabs;
                this.asbplayers = tabsCommand.message.asbplayers;

                for (let c of this.onTabsCallbacks) {
                    c(this.tabs);
                }

                if (tabsCommand.message.ackRequested) {
                    let ackTabsMessage: AckTabsMessage = {
                        command: 'ackTabs',
                        id: id,
                        receivedTabs: this.tabs,
                        sidePanel: this.sidePanel,
                        sidePanelAppRequestedLocation: this.sidePanelAppRequestedLocation,
                        loadedSubtitles: this.loadedSubtitles,
                        subtitleTracks: this.subtitleTracks,
                        syncedVideoElement: this.syncedVideoElement,
                        videoPlayer: this.videoPlayer ?? false,
                    };
                    window.postMessage({
                        sender: 'asbplayerv2',
                        message: ackTabsMessage,
                    });
                }
            } else {
                const command = event.data as ExtensionToAsbPlayerCommand<Message>;
                for (let c of this.onMessageCallbacks) {
                    c({
                        data: command.message,
                        tabId: command.tabId,
                        src: command.src,
                    });
                }
            }
        };

        window.addEventListener('message', this.windowEventListener);
    }

    get supportsDictionaryTokenAnnotationConfig() {
        return this.installed && gte(this.version, '1.19.0');
    }

    get supportsDictionaryMatchAcrossScripts() {
        return this.installed && gte(this.version, '1.18.0');
    }

    get supportsDictionaryWaniKani() {
        return this.installed && gte(this.version, '1.18.0');
    }

    get supportsAutoCopyableTrackSetting() {
        return this.installed && gte(this.version, '1.17.0');
    }

    get supportsSeekableTrackSetting() {
        return this.installed && gte(this.version, '1.17.0');
    }

    get supportsDictionaryBrowser() {
        return this.installed && gte(this.version, '1.17.0');
    }

    get supportsDictionaryStatistics() {
        return this.installed && gte(this.version, '1.16.0');
    }

    get supportsDictionaryYomitanMecab() {
        return this.installed && gte(this.version, '1.15.0');
    }

    get supportsDictionaryTokenStatusDisplayAlpha() {
        return this.installed && gte(this.version, '1.15.0');
    }

    get supportsDictionary() {
        return this.installed && gte(this.version, '1.14.0');
    }

    get supportsPageSettings() {
        return this.installed && gte(this.version, '1.12.0');
    }

    get supportsExportCardBind() {
        return this.installed && gte(this.version, '1.10.0');
    }

    get supportsGlobalState() {
        return this.installed && gte(this.version, '1.9.0');
    }

    get supportsLastSelectedAnkiExportModeSetting() {
        return this.installed && gte(this.version, '1.9.0');
    }

    get supportsCopyHistoryRequest() {
        return this.installed && gte(this.version, '1.7.0');
    }

    get supportsLandingPageStreamingVideoElementSelector() {
        return this.installed && gte(this.version, '1.6.0');
    }

    get supportsPauseOnHover() {
        return this.installed && gte(this.version, '1.4.0');
    }

    get supportsSubtitlesWidthSetting() {
        return this.installed && gte(this.version, '1.4.0');
    }

    get supportsOrderableAnkiFields() {
        return this.installed && gte(this.version, '1.3.0');
    }

    get supportsTrackSpecificSettings() {
        return this.installed && gte(this.version, '1.3.0');
    }

    get supportsSettingsProfiles() {
        return this.installed && gte(this.version, '1.3.0');
    }

    get supportsStreamingVideoOverlay() {
        return this.installed && gte(this.version, '1.1.0');
    }

    get supportsSidePanel() {
        return (
            this.installed &&
            (this.browserFeatures?.sidePanel ?? false) &&
            ((!isFirefox && !isMobile && gte(this.version, '1.0.0')) ||
                (isFirefox && !isMobile && gte(this.version, '1.14.0')))
        );
    }

    get supportsAppIntegration() {
        return this.installed && gte(this.version, '1.0.0');
    }

    get supportsWebSocketClient() {
        return this.installed && gte(this.version, '1.1.0');
    }

    get supportsVideoPlayerMiningCommands() {
        return this.installed && gte(this.version, '1.0.0');
    }

    get supportsPlaybackRateMessage() {
        return this.installed && gte(this.version, '0.24.0');
    }

    get supportsOffsetMessage() {
        return this.installed && gte(this.version, '0.23.0');
    }

    notifySettingsUpdated() {
        const command: AsbPlayerCommand<SettingsUpdatedMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'settings-updated',
            },
            asbplayerId: id,
        };
        window.postMessage(command);
    }

    protected _createResponsePromise<T>(messageId: string, timeout = 5000) {
        return new Promise<T>((resolve, reject) => {
            this._responseResolves[messageId] = resolve;
            setTimeout(() => {
                if (messageId in this._responseResolves) {
                    delete this._responseResolves[messageId];
                    reject('Request timed out');
                }
            }, timeout);
        });
    }

    subscribeTabs(callback: (tabs: VideoTabModel[]) => void) {
        if (this.tabs !== undefined) {
            callback(this.tabs);
        }

        this.onTabsCallbacks.push(callback);
        return () => this._remove(callback, this.onTabsCallbacks);
    }

    subscribe(callback: (message: ExtensionMessage) => void) {
        this.onMessageCallbacks.push(callback);
        return () => this._remove(callback, this.onMessageCallbacks);
    }

    _remove(callback: Function, callbacks: Function[]) {
        for (let i = callbacks.length - 1; i >= 0; --i) {
            if (callback === callbacks[i]) {
                callbacks.splice(i, 1);
                break;
            }
        }
    }

    unbind() {
        window.removeEventListener('message', this.windowEventListener);
        this.onMessageCallbacks = [];
        this.onTabsCallbacks = [];
    }
}
