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
import { noteProblem } from '@/savi/player-problems';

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

    const [target, setTarget] = useState<VideoTabModel>();
    const [subtitleRefreshFailed, setSubtitleRefreshFailed] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const retrySubtitles = useCallback(() => setAttempt((n) => n + 1), []);
    // The panel unmounts the player while switching tabs. Keep its list filters only
    // while that exact selection is still registered, without storing any cues.
    const [filters, setFilters] = useState<{ tab: VideoTabModel; hidden: Record<number, boolean> }[]>([]);
    const disabledSubtitleTracks = useMemo(
        () => filters.find((item) => syncedVideoTab && sameVideoTab(item.tab, syncedVideoTab))?.hidden ?? {},
        [filters, syncedVideoTab]
    );
    const toggleSubtitleTrackInList = useCallback(
        (track: number) => {
            if (!syncedVideoTab) return;
            setFilters((current) => {
                const previous = current.find((item) => sameVideoTab(item.tab, syncedVideoTab));
                const hidden = { ...previous?.hidden };
                if (hidden[track]) delete hidden[track];
                else hidden[track] = true;
                const other = current.filter((item) => item !== previous);
                return Object.keys(hidden).length ? [...other, { tab: syncedVideoTab, hidden }] : other;
            });
        },
        [syncedVideoTab]
    );

    useEffect(() => {
        setTarget(undefined);
        if (currentTabId === undefined) return;
        return extension.subscribeTabs((tabs) => {
            setFilters((current) => {
                if (!current.length) return current;
                const live = current.filter((item) => tabs.some((tab) => sameVideoTab(item.tab, tab)));
                return live.length === current.length ? current : live;
            });
            let latest: VideoTabModel | undefined;
            for (const tab of tabs) {
                if (tab.id !== currentTabId || !tab.synced) continue;
                if (!latest || (tab.syncedTimestamp ?? 0) > (latest.syncedTimestamp ?? 0)) latest = tab;
            }
            // Heartbeats for the same track must not restart an in-flight or failed request.
            setTarget((previous) => (previous && latest && sameVideoTab(previous, latest) ? previous : latest));
            if (!latest) setInitializing(false);
        });
    }, [extension, currentTabId]);

    useEffect(() => {
        setSubtitles(undefined);
        setSubtitleFileNames(undefined);
        setSyncedVideoElement(undefined);
        setSubtitleRefreshFailed(false);
        if (!target || target.id !== currentTabId) return;

        let active = true;
        setInitializing(true);
        const fail = () => {
            if (!active) return;
            active = false;
            noteProblem('subtitles');
            setSubtitleRefreshFailed(true);
            setInitializing(false);
        };
        const timer = window.setTimeout(fail, 10000);
        const request = async () => {
            const message: ExtensionToVideoCommand<RequestSubtitlesMessage> = {
                sender: 'asbplayer-extension-to-video',
                message: { command: 'request-subtitles' },
                src: target.src,
            };
            const response = (await browser.tabs.sendMessage(target.id, message)) as
                | RequestSubtitlesResponse
                | undefined;
            if (!active) return;
            if (
                !Array.isArray(response?.subtitles) ||
                !Array.isArray(response.subtitleFileNames) ||
                response.subtitleFileNames.some((name) => typeof name !== 'string') ||
                response.subtitles.some(
                    (cue) => typeof cue?.text !== 'string' || !Number.isFinite(cue.start) || !Number.isFinite(cue.end)
                )
            ) {
                fail();
                return;
            }
            const subs = response.subtitles;
            const length = subs.length > 0 ? subs[subs.length - 1].end : 0;
            const rows = subs.map((s, index) => ({
                ...s,
                index,
                displayTime: timeDurationDisplay(s.start, length),
            }));
            setSyncedVideoElement(target);
            setSubtitles(rows);
            setSubtitleFileNames(response.subtitleFileNames);
            setInitializing(false);
        };
        void request()
            .catch(fail)
            .finally(() => window.clearTimeout(timer));
        return () => {
            active = false;
            window.clearTimeout(timer);
        };
    }, [target, currentTabId, attempt]);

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
        if (currentTabId === undefined) {
            setViewingAsbplayer(undefined);
            return;
        }

        return extension.subscribeTabs(() => {
            const asbplayer = extension.asbplayers?.find(
                (a) => a.tabId === currentTabId && a.id !== extension.id && !a.sidePanel && !a.videoPlayer
            );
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
        subtitleRefreshFailed,
        retrySubtitles,
        disabledSubtitleTracks,
        toggleSubtitleTrackInList,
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
