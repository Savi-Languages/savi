import {
    ExtensionToVideoCommand,
    RequestSubtitlesMessage,
    VideoTabModel,
    RequestSubtitlesResponse,
    type AsbplayerInstance,
} from '@/lib';
import { SubtitleReader } from '@/lib/subtitle-reader';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PlaybackPreferences, LocalizedError } from '@/player';
import { AlertColor } from '@mui/material/Alert';
import { useTranslation } from 'react-i18next';
import { DisplaySubtitleModel } from '@/player/components/SubtitlePlayer';
import { useCurrentTabId } from '../../hooks/use-current-tab-id';
import { useVideoElementCount } from '../../hooks/use-video-element-count';
import { useAppKeyBinder } from '@/player/hooks/use-app-key-binder';
import { timeDurationDisplay } from '@/lib/util';
import { pgsParserWorkerFactory } from '../../../services/pgs-parser-worker-factory';
import { useSidePanelRequestedLocation } from '../../hooks/use-side-panel-requested-location';
import { type Props, sameVideoTab, sameAsbplayerInstance } from './connections';

export function usePanelSession({ settings, extension }: Props) {
    const { t } = useTranslation();
    const playbackPreferences = useMemo(() => new PlaybackPreferences(settings, extension), [settings, extension]);
    const subtitleReader = useMemo(
        () =>
            new SubtitleReader({
                regexFilter: settings.subtitleRegexFilter,
                regexFilterTextReplacement: settings.subtitleRegexFilterTextReplacement,
                subtitleHtml: settings.subtitleHtml,
                convertNetflixRuby: settings.convertNetflixRuby,
                pgsParserWorkerFactory,
            }),
        [
            settings.subtitleRegexFilter,
            settings.subtitleRegexFilterTextReplacement,
            settings.subtitleHtml,
            settings.convertNetflixRuby,
        ]
    );
    const [subtitles, setSubtitles] = useState<DisplaySubtitleModel[]>();
    const [subtitleFileNames, setSubtitleFileNames] = useState<string[]>();
    const [canDownloadSubtitles, setCanDownloadSubtitles] = useState<boolean>(true);
    const [alert, setAlert] = useState<string>();
    const [alertOpen, setAlertOpen] = useState<boolean>(false);
    const [alertSeverity, setAlertSeverity] = useState<AlertColor>();
    const [initializing, setInitializing] = useState<boolean>(true);
    const [syncedVideoTab, setSyncedVideoElement] = useState<VideoTabModel>();
    const [recordingAudio, setRecordingAudio] = useState<boolean>(false);
    const [viewingAsbplayer, setViewingAsbplayer] = useState<AsbplayerInstance>();

    const keyBinder = useAppKeyBinder(settings.keyBindSet, extension);
    const currentTabId = useCurrentTabId();
    const videoElementCount = useVideoElementCount({ extension, currentTabId });

    useEffect(() => {
        extension.loadedSubtitles = subtitles !== undefined && subtitles.length > 0;
        extension.startHeartbeat();
    }, [extension, subtitles]);

    useEffect(() => {
        setCanDownloadSubtitles(subtitles?.some((s) => s.text !== '') ?? false);
    }, [subtitles]);

    useEffect(() => {
        if (currentTabId === undefined) {
            return;
        }

        return extension.subscribeTabs(async (tabs) => {
            const currentVideoTabs = tabs.filter((t) => t.id === currentTabId);

            if (currentVideoTabs.length > 0) {
                let lastSyncedVideoTab: VideoTabModel | undefined;

                for (const t of currentVideoTabs) {
                    if (!t.synced) {
                        continue;
                    }

                    if (lastSyncedVideoTab === undefined || t.syncedTimestamp! > lastSyncedVideoTab.syncedTimestamp!) {
                        lastSyncedVideoTab = t;
                    }
                }

                if (
                    lastSyncedVideoTab !== undefined &&
                    (syncedVideoTab === undefined || !sameVideoTab(lastSyncedVideoTab, syncedVideoTab))
                ) {
                    const message: ExtensionToVideoCommand<RequestSubtitlesMessage> = {
                        sender: 'asbplayer-extension-to-video',
                        message: {
                            command: 'request-subtitles',
                        },
                        src: lastSyncedVideoTab.src,
                    };
                    const response = (await browser.tabs.sendMessage(lastSyncedVideoTab.id, message)) as
                        | RequestSubtitlesResponse
                        | undefined;

                    if (response !== undefined) {
                        const subs = response.subtitles;
                        const length = subs.length > 0 ? subs[subs.length - 1].end : 0;
                        setSyncedVideoElement(lastSyncedVideoTab);
                        setSubtitles(
                            subs.map((s, index) => ({
                                ...s,
                                index,
                                displayTime: timeDurationDisplay(s.start, length),
                            }))
                        );
                        setSubtitleFileNames(response.subtitleFileNames);
                    }
                }
            }

            setInitializing(false);
        });
    }, [extension, subtitles, initializing, currentTabId, syncedVideoTab]);

    useEffect(() => {
        return extension.subscribe((message) => {
            if (message.data.command === 'close-side-panel') {
                window.close();
            }
        });
    }, [extension]);

    useEffect(() => {
        // Allows background script to detect when the side panel has closed. See background.ts.
        browser.runtime.connect({ name: `asbplayer-side-panel-${extension.id}` });
    }, [extension]);

    const { appRequestedLocation, extensionRequestedLocation } = useSidePanelRequestedLocation();

    useEffect(() => {
        extension.sidePanelAppRequestedLocation = appRequestedLocation;
        // Force restarts the heartbeat so that the tab registry can immediately receive the new location
        extension.startHeartbeat();
    }, [extension, appRequestedLocation]);

    useEffect(() => {
        if (currentTabId === undefined || syncedVideoTab === undefined) {
            return;
        }

        return extension.subscribeTabs((tabs) => {
            const tabStillExists =
                tabs.find((t) => t.id === syncedVideoTab.id && t.src === syncedVideoTab.src && t.synced) !== undefined;

            if (!tabStillExists) {
                setSubtitles(undefined);
                setSyncedVideoElement(undefined);
            }
        });
    }, [extension, currentTabId, syncedVideoTab]);

    useEffect(() => {
        if (currentTabId === undefined) {
            setViewingAsbplayer(undefined);
            return;
        }

        return extension.subscribeTabs(() => {
            const asbplayer = extension.asbplayers?.find((a) => a.tabId === currentTabId && !a.videoPlayer);
            if (asbplayer === undefined) {
                setViewingAsbplayer(undefined);
                return;
            }

            if (viewingAsbplayer === undefined || !sameAsbplayerInstance(asbplayer, viewingAsbplayer)) {
                setViewingAsbplayer(asbplayer);
            }
        });
    }, [currentTabId, viewingAsbplayer, extension]);

    useEffect(() => {
        return extension.subscribe((message) => {
            if (message.data.command === 'recording-started') {
                setRecordingAudio(true);
            } else if (message.data.command === 'recording-finished') {
                setRecordingAudio(false);
            }
        });
    }, [extension]);

    useEffect(() => {
        return keyBinder.bindToggleSidePanel(
            () => window.close(),
            () => false
        );
    }, [keyBinder]);

    const handleError = useCallback(
        (message: any) => {
            console.error(message);

            setAlertSeverity('error');

            if (message instanceof LocalizedError) {
                setAlert(t(message.locKey, message.locParams) ?? '<failed to localize error>');
            } else if (message instanceof Error) {
                setAlert(message.message);
            } else if (typeof message === 'string') {
                setAlert(message);
            } else {
                setAlert(String(message));
            }

            setAlertOpen(true);
        },
        [t]
    );

    const handleAlertClosed = useCallback(() => setAlertOpen(false), []);
    return {
        syncedVideoTab,
        currentTabId,
        subtitles,
        subtitleFileNames,
        subtitleReader,
        viewingAsbplayer,
        recordingAudio,
        initializing,
        videoElementCount,
        alertOpen,
        handleAlertClosed,
        alertSeverity,
        alert,
        appRequestedLocation,
        extensionRequestedLocation,
        canDownloadSubtitles,
        playbackPreferences,
        handleError,
        setSubtitles,
        keyBinder,
    };
}
