import {
    AckTabsMessage,
    AsbplayerHeartbeatMessage,
    AsbplayerInstance,
    ExtensionToAsbPlayerCommandTabsCommand,
    SidePanelLocation,
    VideoHeartbeatMessage,
    VideoTabModel,
    SubtitleTrack,
} from '@/lib';
import { SettingsProvider } from '@/lib/settings';
import type { VideoElement, Asbplayer } from './models';

export abstract class TabState {
    protected readonly _settings: SettingsProvider;
    private _onSyncedElementCallbacks: (() => void)[] = [];
    private _onAsbplayerInstanceCallbacks: (() => void)[] = [];

    constructor(settings: SettingsProvider) {
        this._settings = settings;

        // Update video element state on tab changes
        // Triggers events for when synced video elements appear/disappear
        browser.tabs.onRemoved.addListener((tabId, removeInfo) => {
            this._removeVideoElementsInTab(tabId);
            this._removeAsbplayersInTab(tabId);
        });
        browser.tabs.onUpdated.addListener((tabId, updateInfo) => {
            let shouldGarbageCollect = false;

            if (updateInfo.status === 'loading' && updateInfo.url === undefined) {
                // New tab, or tab was refreshed
                shouldGarbageCollect = true;
            } else if (updateInfo.url !== undefined) {
                // Navigated to different URL
                shouldGarbageCollect = true;
            }

            if (shouldGarbageCollect) {
                this._removeVideoElementsInTab(tabId);
                this._removeAsbplayersInTab(tabId);
            }
        });

        // A replaced tab (e.g. Chrome reactivating a discarded tab under a new id) fires
        // onReplaced, not onRemoved, for the old id...without this the old id's bound
        // media would remain in the registry forever.
        browser.tabs.onReplaced.addListener((_addedTabId, removedTabId) => {
            this._removeVideoElementsInTab(removedTabId);
            this._removeAsbplayersInTab(removedTabId);
        });
    }

    private async _fetchVideoElementState(): Promise<{ [key: string]: VideoElement }> {
        const result = await browser.storage.session.get('tabRegistryVideoElements');
        return (result && (result.tabRegistryVideoElements as { [key: string]: VideoElement })) ?? {};
    }

    private async _saveVideoElementState(state: { [key: string]: VideoElement }) {
        await browser.storage.session.set({ tabRegistryVideoElements: state });
    }

    private async _removeVideoElementsInTab(tabId: number) {
        await this._videoElements((videoElements) => {
            let changed = false;

            for (const [k, v] of Object.entries(videoElements)) {
                if (v.tab.id === tabId) {
                    delete videoElements[k];
                    changed = true;
                }
            }

            return changed;
        });
    }

    protected async _videoElements(mutator?: (videoElements: { [key: string]: VideoElement }) => boolean) {
        const videoElements = await this._fetchVideoElementState();
        const oldVideoElements = { ...videoElements };

        let changed = false;

        if (mutator !== undefined) {
            changed = mutator(videoElements) || changed;
        }

        if (changed) {
            await this._saveVideoElementState(videoElements);
        }

        const oldSyncedElementExists = Object.values(oldVideoElements).find((v) => v.synced) !== undefined;
        const syncedElementExists = Object.values(videoElements).find((v) => v.synced) !== undefined;

        if (this._onSyncedElementCallbacks.length > 0 && !oldSyncedElementExists && syncedElementExists) {
            for (const c of this._onSyncedElementCallbacks) {
                c();
            }
        }

        return videoElements;
    }

    private async _fetchAsbplayerState(): Promise<{ [key: string]: Asbplayer }> {
        const result = await browser.storage.session.get('tabRegistryAsbplayers');
        return (result && (result.tabRegistryAsbplayers as { [key: string]: Asbplayer })) ?? {};
    }

    private async _saveAsbplayerState(state: { [key: string]: Asbplayer }) {
        await browser.storage.session.set({ tabRegistryAsbplayers: state });
    }

    private async _removeAsbplayersInTab(tabId: number) {
        await this._asbplayers((asbplayers) => {
            let changed = false;

            for (const [k, v] of Object.entries(asbplayers)) {
                if (v.tab?.id === tabId) {
                    delete asbplayers[k];
                    changed = true;
                }
            }

            return changed;
        });
    }

    protected async _asbplayers(mutator?: (asbplayers: { [key: string]: Asbplayer }) => boolean) {
        const asbplayers = await this._fetchAsbplayerState();
        const oldAsbplayers = { ...asbplayers };
        let changed = false;
        const now = Date.now();

        for (const id in asbplayers) {
            const asbplayer = asbplayers[id];
            const disappeared = asbplayer.sidePanel && now - asbplayer.timestamp >= 5000;

            if (disappeared) {
                changed = true;
                delete asbplayers[id];
            }
        }

        if (mutator !== undefined) {
            changed = mutator(asbplayers) || changed;
        }

        let newAsplayerAppeared = false;

        if (changed) {
            await this._saveAsbplayerState(asbplayers);
            newAsplayerAppeared = Object.keys(asbplayers).some((asbplayerId) => !(asbplayerId in oldAsbplayers));
        }

        if (newAsplayerAppeared) {
            for (const c of this._onAsbplayerInstanceCallbacks) {
                c();
            }
        }

        return asbplayers;
    }

    async onAsbplayerHeartbeat(
        tab: Browser.tabs.Tab | undefined,
        {
            id: asbplayerId,
            videoPlayer,
            sidePanel,
            sidePanelAppRequestedLocation,
            receivedTabs,
            loadedSubtitles,
            subtitleTracks,
            syncedVideoElement,
        }: AsbplayerHeartbeatMessage
    ) {
        this._updateAsbplayers(
            tab,
            asbplayerId,
            videoPlayer,
            sidePanel ?? false,
            sidePanelAppRequestedLocation,
            loadedSubtitles ?? false,
            subtitleTracks,
            receivedTabs,
            syncedVideoElement
        );

        try {
            const command: ExtensionToAsbPlayerCommandTabsCommand = {
                sender: 'asbplayer-extension-to-player',
                message: {
                    command: 'tabs',
                    tabs: await this.activeVideoElements(),
                    asbplayers: await this.asbplayerInstances(),
                    ackRequested: false,
                },
            };

            if (tab?.id) {
                await browser.tabs.sendMessage(tab.id, command);
            } else {
                await browser.runtime.sendMessage(command);
            }
        } catch (e) {
            // Swallow
        }
    }

    async onAsbplayerAckTabs(
        tab: Browser.tabs.Tab | undefined,
        {
            id: asbplayerId,
            videoPlayer,
            sidePanel,
            sidePanelAppRequestedLocation,
            loadedSubtitles,
            subtitleTracks,
            receivedTabs,
            syncedVideoElement,
        }: AckTabsMessage
    ) {
        this._updateAsbplayers(
            tab,
            asbplayerId,
            videoPlayer,
            sidePanel ?? false,
            sidePanelAppRequestedLocation,
            loadedSubtitles ?? false,
            subtitleTracks,
            receivedTabs,
            syncedVideoElement
        );
    }

    private async _updateAsbplayers(
        tab: Browser.tabs.Tab | undefined,
        asbplayerId: string,
        videoPlayer: boolean,
        sidePanel: boolean,
        sidePanelAppRequestedLocation: SidePanelLocation | undefined,
        loadedSubtitles: boolean,
        subtitleTracks: SubtitleTrack[] | undefined,
        receivedTabs: VideoTabModel[] | undefined,
        syncedVideoElement: VideoTabModel | undefined
    ) {
        const slimTab =
            tab === undefined || tab.id === undefined
                ? undefined
                : {
                      id: tab.id,
                      title: tab.title ?? '',
                      url: tab.url ?? '',
                      faviconUrl: tab.favIconUrl,
                  };
        await this._asbplayers((asbplayers) => {
            asbplayers[asbplayerId] = {
                tab: slimTab,
                id: asbplayerId,
                timestamp: Date.now(),
                receivedTabs,
                sidePanel,
                sidePanelAppRequestedLocation,
                loadedSubtitles,
                subtitleTracks,
                videoPlayer,
                syncedVideoElement,
            };
            return true;
        });
    }

    async onAsbplayerRemoved(id: string) {
        await this._asbplayers((asbplayers) => {
            if (id in asbplayers) {
                delete asbplayers[id];
                return true;
            }
            return false;
        });
    }

    async activeVideoElements() {
        const videoElements = await this._videoElements();
        const activeVideoElements: VideoTabModel[] = [];

        for (const id in videoElements) {
            const videoElement = videoElements[id];

            if (videoElement.tab.id) {
                const element: VideoTabModel = {
                    id: videoElement.tab.id,
                    title: videoElement.tab.title,
                    faviconUrl: videoElement.tab.faviconUrl,
                    src: videoElement.src,
                    subscribed: videoElement.subscribed,
                    synced: videoElement.synced,
                    loadedSubtitles: videoElement.loadedSubtitles ?? false,
                    subtitleTracks: videoElement.subtitleTracks,
                    syncedTimestamp: videoElement.syncedTimestamp,
                };
                activeVideoElements.push(element);
            }
        }

        return activeVideoElements;
    }

    async asbplayerInstances() {
        const asbplayers = await this._asbplayers();
        const asbplayerInstances: AsbplayerInstance[] = [];

        for (const asbplayer of Object.values(asbplayers)) {
            asbplayerInstances.push({
                id: asbplayer.id,
                tabId: asbplayer.tab?.id,
                sidePanel: asbplayer.sidePanel ?? false,
                timestamp: asbplayer.timestamp,
                videoPlayer: asbplayer.videoPlayer,
                loadedSubtitles: asbplayer.loadedSubtitles ?? false,
                subtitleTracks: asbplayer.subtitleTracks,
                syncedVideoElement: asbplayer.syncedVideoElement,
            });
        }

        return asbplayerInstances;
    }

    async onVideoElementHeartbeat(
        tab: Browser.tabs.Tab,
        src: string,
        { subscribed, synced, syncedTimestamp, loadedSubtitles, subtitleTracks }: VideoHeartbeatMessage
    ) {
        if (tab.id === undefined) {
            return;
        }

        const tabId = tab.id;

        await this._videoElements((videoElements) => {
            videoElements[`${tab.id}:${src}`] = {
                tab: {
                    id: tabId,
                    title: tab.title ?? '',
                    url: tab.url ?? '',
                    faviconUrl: tab.favIconUrl,
                },
                src,
                subscribed,
                timestamp: Date.now(),
                synced,
                syncedTimestamp,
                loadedSubtitles,
                subtitleTracks,
            };
            return true;
        });
    }

    async onVideoElementDisappeared(tab: Browser.tabs.Tab, src: string) {
        await this._videoElements((videoElements) => {
            const key = `${tab.id}:${src}`;

            if (key in videoElements) {
                delete videoElements[key];
                return true;
            }

            return false;
        });
    }

    onSyncedElement(callback: () => void) {
        this._onSyncedElementCallbacks.push(callback);
    }

    onAsbplayerInstance(callback: () => void) {
        this._onAsbplayerInstanceCallbacks.push(callback);
    }
}
