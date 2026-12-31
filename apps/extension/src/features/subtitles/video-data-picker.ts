import { rememberedCaption } from '@/savi/subtitles/caption-source';
import {
    ActiveProfileMessage,
    ConfirmedVideoDataSubtitleTrack,
    OpenAsbplayerSettingsMessage,
    SerializedSubtitleFile,
    SettingsUpdatedMessage,
    VideoDataUiBridgeConfirmMessage,
    VideoDataUiBridgeDownloadOnlineSubtitleMessage,
    VideoDataUiBridgeSearchOnlineSubtitlesMessage,
    VideoDataUiBridgeOpenFileMessage,
    VideoDataUiBridgeSetOnlineSubtitleSourceConfigMessage,
    VideoToExtensionCommand,
} from '@/lib';
import { SettingsProvider } from '@/lib/settings';

import Binding from '@/services/binding';

import UiFrame from '@/services/ui-frame';

import { ExtensionGlobalStateProvider } from '@/services/extension-global-state-provider';
import { primarySubtag } from '@/savi/subtitles/track-select';
import {
    SaviCommand,
    SaviOpenSubtitlesSearchMessage,
    SaviOpenSubtitlesSearchResponse,
    SaviOpenSubtitlesDownloadMessage,
    SaviOpenSubtitlesDownloadResponse,
} from '@/savi/messages';
import { saviRoamingSettings } from './savi-subtitle-auto-load';

interface PickerPorts {
    frame(): UiFrame;
    context: Binding;
    settings: SettingsProvider;
    globalStateProvider: ExtensionGlobalStateProvider;
    hideAndResume(): void;
    downloadGuard(): () => boolean;
    syncData(tracks: ConfirmedVideoDataSubtitleTrack[], syncWithAsbplayerId?: string): Promise<boolean>;
    syncSubtitles(files: SerializedSubtitleFile[], flatten: boolean): Promise<boolean>;
    rememberLanguages(languages: string[]): Promise<void>;
    reportError(error: string): Promise<unknown>;
}

export async function pickerClient(ports: PickerPorts) {
    ports.frame().language = await ports.settings.getSingle('language');
    const isNewClient = await ports.frame().bind();
    const client = await ports.frame().client();

    if (isNewClient) {
        client.onMessage(async (message) => {
            if ('openSettings' === message.command) {
                const openSettingsCommand: VideoToExtensionCommand<OpenAsbplayerSettingsMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'open-asbplayer-settings',
                    },
                    src: ports.context.registeredVideoSrc,
                };
                browser.runtime.sendMessage(openSettingsCommand);
                return;
            }

            if ('activeProfile' === message.command) {
                const activeProfileMessage = message as ActiveProfileMessage;
                await ports.context.settings.setActiveProfile(activeProfileMessage.profile);
                const settingsUpdatedCommand: VideoToExtensionCommand<SettingsUpdatedMessage> = {
                    sender: 'asbplayer-video',
                    message: {
                        command: 'settings-updated',
                    },
                    src: ports.context.registeredVideoSrc,
                };
                browser.runtime.sendMessage(settingsUpdatedCommand);
                return;
            }

            if ('dismissFtue' === message.command) {
                ports.globalStateProvider.set({ ftueHasSeenSubtitleTrackSelector: true }).catch(console.error);
                return;
            }

            if ('setOnlineSubtitleSourceConfig' === message.command) {
                const setOnlineSubtitleSourceConfigMessage =
                    message as VideoDataUiBridgeSetOnlineSubtitleSourceConfigMessage;
                const currentOnlineSubtitleSourceConfig = (
                    await ports.globalStateProvider.get(['onlineSubtitleSourceConfig'])
                ).onlineSubtitleSourceConfig;

                await ports.globalStateProvider.set({
                    onlineSubtitleSourceConfig: {
                        ...currentOnlineSubtitleSourceConfig,
                        ...setOnlineSubtitleSourceConfigMessage.state,
                    },
                });
                return;
            }

            // SV-44: OpenSubtitles on behalf of the picker.
            //
            // The picker is a `srcdoc` iframe, so it inherits the PAGE's
            // origin and has no extension APIs — `browser.runtime` is
            // undefined there. It asks over the bridge and this content
            // script, which does have them, makes the call and replies on
            // the message id.
            if ('searchOnlineSubtitles' === message.command) {
                const searchMessage = message as VideoDataUiBridgeSearchOnlineSubtitlesMessage;
                // The target language is resolved HERE, not in the picker:
                // it lives in the roaming settings, which that frame also
                // cannot read. Empty means "every language" — better than
                // silently filtering to nothing.
                let languages = '';
                try {
                    const { targetLanguage } = await saviRoamingSettings();
                    languages = primarySubtag(targetLanguage ?? '');
                } catch {
                    // Search unfiltered rather than not at all.
                }

                const command: SaviCommand<SaviOpenSubtitlesSearchMessage> = {
                    sender: 'savi-video',
                    message: {
                        command: 'savi-opensubtitles-search',
                        query: searchMessage.query,
                        languages,
                        seasonNumber: searchMessage.seasonNumber,
                        episodeNumber: searchMessage.episodeNumber,
                    },
                };

                let response: SaviOpenSubtitlesSearchResponse;
                try {
                    response = ((await browser.runtime.sendMessage(command)) as
                        | SaviOpenSubtitlesSearchResponse
                        | undefined) ?? { ok: false };
                } catch (e) {
                    response = { ok: false, errorMessage: e instanceof Error ? e.message : String(e) };
                }

                // Always reply, even on failure: the picker awaits this id
                // and would otherwise sit on a spinner until the bridge
                // timeout, which reads as a hung button.
                client.sendMessage({ messageId: searchMessage.messageId, ...response });
                return;
            }

            if ('downloadOnlineSubtitle' === message.command) {
                const downloadMessage = message as VideoDataUiBridgeDownloadOnlineSubtitleMessage;
                const command: SaviCommand<SaviOpenSubtitlesDownloadMessage> = {
                    sender: 'savi-video',
                    message: {
                        command: 'savi-opensubtitles-download',
                        fileId: downloadMessage.fileId,
                        fileName: downloadMessage.fileName,
                    },
                };

                let response: SaviOpenSubtitlesDownloadResponse;
                try {
                    response = ((await browser.runtime.sendMessage(command)) as
                        | SaviOpenSubtitlesDownloadResponse
                        | undefined) ?? { ok: false };
                } catch (e) {
                    response = { ok: false, errorMessage: e instanceof Error ? e.message : String(e) };
                }

                client.sendMessage({ messageId: downloadMessage.messageId, ...response });
                return;
            }

            if ('cancel' === message.command) {
                ports.hideAndResume();
                return;
            }

            let dataWasSynced = true;

            if ('confirm' === message.command) {
                const confirmMessage = message as VideoDataUiBridgeConfirmMessage;

                const data = confirmMessage.data as ConfirmedVideoDataSubtitleTrack[];
                const isCurrent = ports.downloadGuard();
                dataWasSynced = (await ports.syncData(data, confirmMessage.syncWithAsbplayerId)) && isCurrent();

                if (dataWasSynced && confirmMessage.shouldRememberTrackChoices) {
                    const languages = confirmMessage.data
                        .map(rememberedCaption)
                        .filter((language) => language !== undefined) as string[];
                    await ports.rememberLanguages(languages).catch(() => {});
                    dataWasSynced = isCurrent();
                }
            } else if ('openFile' === message.command) {
                const openFileMessage = message as VideoDataUiBridgeOpenFileMessage;
                const subtitles = openFileMessage.subtitles as SerializedSubtitleFile[];

                try {
                    dataWasSynced = await ports.syncSubtitles(subtitles, false);
                } catch (e) {
                    if (e instanceof Error) {
                        await ports.reportError(e.message);
                    }
                }
            }

            if (dataWasSynced) {
                ports.hideAndResume();
            }
        });
    }

    ports.frame().show();
    return client;
}

export class VideoDataPickerPlayback {
    private _wasPaused?: boolean;
    private _playBlocker?: () => void;
    private _openedLocation?: string;
    private _fullscreenElement?: Element;
    private _activeElement?: Element;

    constructor(
        private readonly context: Binding,
        private readonly hidePicker: () => void
    ) {}

    reset() {
        this._cleanupPlayBlocker();
        this._openedLocation = undefined;
    }

    get openedLocation() {
        return this._openedLocation;
    }

    prepareShow() {
        this._openedLocation = window.location.href;
        this._wasPaused = this._wasPaused ?? this.context.video.paused;
        this.context.pause();

        // Some players (e.g. Hulu) call video.play() on an internal timer that
        // ignores the picker being open. Re-pause on any play event until the
        // picker is dismissed.
        if (!this._playBlocker) {
            this._playBlocker = () => {
                this.context.pause();
            };
            this.context.video.addEventListener('play', this._playBlocker);
        }

        if (document.fullscreenElement) {
            this._fullscreenElement = document.fullscreenElement;
            document.exitFullscreen();
        }

        if (document.activeElement) {
            this._activeElement = document.activeElement;
        }

        this.context.keyBindings.unbind();
        this.context.subtitleController.forceHideSubtitles = true;
        this.context.mobileVideoOverlayController.forceHide = true;
    }

    private _cleanupPlayBlocker() {
        if (this._playBlocker) {
            this.context.video.removeEventListener('play', this._playBlocker);
            this._playBlocker = undefined;
        }
    }

    hideAndResume() {
        const samePage = this._openedLocation === window.location.href;
        this._cleanupPlayBlocker();
        this._openedLocation = undefined;
        this.context.keyBindings.bind(this.context);
        this.context.subtitleController.forceHideSubtitles = false;
        this.context.mobileVideoOverlayController.forceHide = false;
        this.hidePicker();

        if (this._fullscreenElement) {
            this._fullscreenElement.requestFullscreen();
            this._fullscreenElement = undefined;
        }

        if (this._activeElement) {
            if (typeof (this._activeElement as HTMLElement).focus === 'function') {
                (this._activeElement as HTMLElement).focus();
            }

            this._activeElement = undefined;
        } else {
            window.focus();
        }

        if (samePage && this._wasPaused === false) {
            this.context.play(true);
        }

        this._wasPaused = undefined;
    }
}
