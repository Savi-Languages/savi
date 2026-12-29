import { VideoTabModel, type AsbplayerInstance } from '@/lib';
import { AsbplayerSettings, SettingsProvider } from '@/lib/settings';
import { ChromeExtension } from '@/player';
import { MiningContext } from '@/player/services/mining-context';
import { DictionaryProvider } from '@/lib/dictionary-db';

export interface Props {
    dictionaryProvider: DictionaryProvider;
    settingsProvider: SettingsProvider;
    settings: AsbplayerSettings;
    extension: ChromeExtension;
}

export const sameVideoTab = (a: VideoTabModel, b: VideoTabModel) => {
    return a.id === b.id && a.src === b.src && a.synced === b.synced && a.syncedTimestamp === b.syncedTimestamp;
};

export const sameAsbplayerInstance = (a: AsbplayerInstance, b: AsbplayerInstance) => {
    if (a.syncedVideoElement === undefined) {
        if (b.syncedVideoElement !== a.syncedVideoElement) {
            return false;
        } // else both undefined
    } else {
        if (b.syncedVideoElement === undefined) {
            return false;
        }

        if (!sameVideoTab(a.syncedVideoElement, b.syncedVideoElement)) {
            return false;
        }
    }

    return (
        a.id === b.id &&
        a.tabId === b.tabId &&
        a.sidePanel === b.sidePanel &&
        a.timestamp === b.timestamp &&
        a.videoPlayer === b.videoPlayer &&
        a.loadedSubtitles === b.loadedSubtitles
    );
};

export const emptyArray: VideoTabModel[] = [];
export const miningContext = new MiningContext();
