import { guideUrl } from '@/lib/project-links';
import Box from '@mui/material/Box';
import {
    AsbPlayerToVideoCommandV2,
    MediaFragment,
    CopyHistoryItem,
    ExtensionToVideoCommand,
    ShowAnkiUiMessage,
    ExtensionToAsbPlayerCommand,
    CopySubtitleMessage,
    CardModel,
    JumpToSubtitleMessage,
    DownloadImageMessage,
    DownloadAudioMessage,
    type Command,
    type OpenStatisticsOverlayMessage,
} from '@/lib';
import { AudioClip } from '@/lib/audio-clip';
import { useCopyHistory } from '@/player';
import { useI18n } from '../hooks/use-i18n';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Player from '@/player/components/Player';
import Alert from '@/player/components/Alert';
import SidePanelHome from './SidePanelHome';
import CenteredGridContainer from './CenteredGridContainer';
import CenteredGridItem from './CenteredGridItem';
import CircularProgress from '@mui/material/CircularProgress';
import SidePanelBottomControls from './SidePanelBottomControls';
import SidePanelRecordingOverlay from './SidePanelRecordingOverlay';
import SidePanelTopControls from './SidePanelTopControls';
import CopyHistory from '@/player/components/CopyHistory';
import BulkExportModal from '@/player/components/BulkExportModal';
import { IndexedDBCopyHistoryRepository } from '@/lib/copy-history';
import { mp3WorkerFactory } from '../../services/mp3-worker-factory';
import StatisticsDrawer from '@/ui/components/StatisticsDrawer';
import { clearExtensionRequestedLocation } from '@/services/side-panel';
import { uiTabRegistry } from '../hooks/use-media-id';
import { createStatisticsPopup } from '@/features/statistics/statistics-popup';
import { type Props, emptyArray, miningContext } from './side-panel/connections';
import { usePanelSession } from './side-panel/usePanelSession';
import { usePanelActions } from './side-panel/usePanelActions';

export default function SidePanel(props: Props) {
    const { dictionaryProvider, settingsProvider, settings, extension } = props;
    const panelSession = usePanelSession(props);
    const {
        viewingAsbplayer,
        currentTabId,
        recordingAudio,
        syncedVideoTab,
        initializing,
        videoElementCount,
        alertOpen,
        handleAlertClosed,
        alertSeverity,
        alert,
        appRequestedLocation,
        extensionRequestedLocation,
        subtitles,
        canDownloadSubtitles,
        subtitleReader,
        playbackPreferences,
        handleError,
        setSubtitles,
        keyBinder,
    } = panelSession;
    const panelActions = usePanelActions(props, panelSession);
    const {
        handleMouseMove,
        handleLoadSubtitles,
        topControlsRef,
        showTopControls,
        handleDownloadSubtitles,
        handleBulkExportSubtitles,
        handleMineSubtitle,
        bulkOpen,
        bulkCurrent,
        bulkTotal,
        handleBulkExportCancel,
    } = panelActions;

    const copyHistoryRepository = useMemo(
        () => new IndexedDBCopyHistoryRepository(settings.miningHistoryStorageLimit),
        [settings.miningHistoryStorageLimit]
    );
    const { copyHistoryItems, refreshCopyHistory, deleteCopyHistoryItem, deleteAllCopyHistoryItems } = useCopyHistory(
        settings.miningHistoryStorageLimit,
        copyHistoryRepository
    );
    useEffect(() => {
        if (viewingAsbplayer) {
            refreshCopyHistory();
        }
    }, [refreshCopyHistory, viewingAsbplayer]);
    const [showCopyHistory, setShowCopyHistory] = useState<boolean>(false);
    const handleShowCopyHistory = useCallback(async () => {
        await refreshCopyHistory();
        setShowCopyHistory(true);
    }, [refreshCopyHistory]);
    const handleCloseCopyHistory = useCallback(() => {
        setShowCopyHistory(false);
        void clearExtensionRequestedLocation();
    }, []);
    const handleClipAudio = useCallback(
        async (item: CopyHistoryItem) => {
            if (viewingAsbplayer) {
                if (currentTabId) {
                    const downloadAudioCommand: ExtensionToAsbPlayerCommand<DownloadAudioMessage> = {
                        sender: 'asbplayer-extension-to-player',
                        message: {
                            command: 'download-audio',
                            ...item,
                        },
                    };
                    browser.tabs.sendMessage(currentTabId, downloadAudioCommand);
                }
            } else {
                const clip = AudioClip.fromCard(item, settings.audioPaddingStart, settings.audioPaddingEnd, false);

                if (clip) {
                    if (settings.preferMp3) {
                        const worker = await mp3WorkerFactory();
                        clip.toMp3(() => worker).download();
                    } else {
                        clip.download();
                    }
                }
            }
        },
        [settings, currentTabId, viewingAsbplayer]
    );
    const handleDownloadImage = useCallback(
        (item: CopyHistoryItem) => {
            if (viewingAsbplayer) {
                if (currentTabId) {
                    const downloadImageCommand: ExtensionToAsbPlayerCommand<DownloadImageMessage> = {
                        sender: 'asbplayer-extension-to-player',
                        message: {
                            command: 'download-image',
                            ...item,
                        },
                    };
                    browser.tabs.sendMessage(currentTabId, downloadImageCommand);
                }
            } else {
                const image = MediaFragment.fromCard(
                    item,
                    settings.maxImageWidth,
                    settings.maxImageHeight,
                    settings.mediaFragmentFormat,
                    settings.mediaFragmentTrimStart,
                    settings.mediaFragmentTrimEnd,
                    settings.mediaFragmentMaxClipLength
                );

                if (image) {
                    image.download();
                }
            }
        },
        [settings, currentTabId, viewingAsbplayer]
    );
    const handleJumpToSubtitle = useCallback(
        (card: CardModel) => {
            if (!currentTabId || !viewingAsbplayer) {
                return;
            }

            const asbplayerCommand: ExtensionToAsbPlayerCommand<JumpToSubtitleMessage> = {
                sender: 'asbplayer-extension-to-player',
                message: {
                    command: 'jump-to-subtitle',
                    subtitle: card.subtitle,
                    subtitleFileName: card.subtitleFileName,
                },
            };
            browser.tabs.sendMessage(currentTabId, asbplayerCommand);
        },
        [currentTabId, viewingAsbplayer]
    );
    const handleAnki = useCallback(
        (copyHistoryItem: CopyHistoryItem) => {
            if (currentTabId === undefined) {
                return;
            }

            const message: ShowAnkiUiMessage = {
                ...copyHistoryItem,
                command: 'show-anki-ui',
            };
            const videoCommand: ExtensionToVideoCommand<ShowAnkiUiMessage> = {
                sender: 'asbplayer-extension-to-video',
                message,
            };
            const asbplayerCommand: ExtensionToAsbPlayerCommand<ShowAnkiUiMessage> = {
                sender: 'asbplayer-extension-to-player',
                message,
            };
            browser.tabs.sendMessage(currentTabId, videoCommand);
            browser.tabs.sendMessage(currentTabId, asbplayerCommand);
        },
        [currentTabId]
    );

    const recordingAudioRef = useRef(recordingAudio);
    recordingAudioRef.current = recordingAudio;

    const handleMineFromSubtitlePlayer = useCallback(
        (card: CardModel) => {
            if (syncedVideoTab === undefined) {
                return;
            }

            if (recordingAudioRef.current || currentTabId !== syncedVideoTab.id) {
                return;
            }

            const message: AsbPlayerToVideoCommandV2<CopySubtitleMessage> = {
                sender: 'asbplayerv2',
                message: {
                    command: 'copy-subtitle',
                    subtitle: card.subtitle,
                    surroundingSubtitles: card.surroundingSubtitles,
                    postMineAction: settings.clickToMineDefaultAction,
                },
                tabId: syncedVideoTab.id,
                src: syncedVideoTab.src,
            };
            browser.runtime.sendMessage(message);
        },
        [syncedVideoTab, settings.clickToMineDefaultAction, currentTabId]
    );

    const handleOpenUserGuide = useCallback(() => {
        browser.tabs.create({ active: true, url: guideUrl });
    }, []);
    const noOp = useCallback(() => {}, []);

    const { initialized: i18nInitialized } = useI18n({ language: settings.language });

    const [statisticsOpen, setStatisticsOpen] = useState<boolean>(false);
    const handleShowStatistics = useCallback(() => setStatisticsOpen(true), []);
    const handleCloseStatistics = useCallback(() => {
        setStatisticsOpen(false);
        void clearExtensionRequestedLocation();
    }, []);
    const handleOpenStatisticsOverlay = useCallback(
        (mediaId: string) => {
            if (currentTabId === undefined) {
                return;
            }
            const command: Command<OpenStatisticsOverlayMessage> = {
                sender: 'asbplayerv2',
                message: {
                    command: 'open-statistics-overlay',
                    mediaId,
                    force: true,
                },
            };
            browser.runtime.sendMessage(command);
        },
        [currentTabId]
    );
    const handleViewAnnotationSettings = useCallback(() => {
        browser.tabs.create({
            url: `${browser.runtime.getURL('/options.html')}#annotation`,
            active: true,
        });
    }, []);

    if (!i18nInitialized) {
        return null;
    }

    if (initializing || currentTabId === undefined || videoElementCount === undefined) {
        return (
            <CenteredGridContainer>
                <CenteredGridItem>
                    <CircularProgress color="primary" />
                </CenteredGridItem>
            </CenteredGridContainer>
        );
    }

    return (
        <div style={{ width: '100%', height: '100dvh', position: 'relative' }} onMouseMove={handleMouseMove}>
            <Alert open={alertOpen} onClose={handleAlertClosed} autoHideDuration={3000} severity={alertSeverity}>
                {alert}
            </Alert>
            {viewingAsbplayer && (appRequestedLocation === 'mining-history' || appRequestedLocation === undefined) && (
                <CopyHistory
                    open={true}
                    showBackButton={false}
                    items={copyHistoryItems}
                    forceShowDownloadOptions={true}
                    onClose={noOp}
                    onDelete={deleteCopyHistoryItem}
                    onDeleteAll={deleteAllCopyHistoryItems}
                    onAnki={handleAnki}
                    onClipAudio={handleClipAudio}
                    onDownloadImage={handleDownloadImage}
                    onSelect={handleJumpToSubtitle}
                />
            )}
            {viewingAsbplayer && appRequestedLocation === 'statistics' && (
                <StatisticsDrawer
                    mediaId={viewingAsbplayer.syncedVideoElement?.src ?? viewingAsbplayer.id}
                    open
                    hasSubtitles={viewingAsbplayer.loadedSubtitles}
                    settings={settings}
                    showBackButton={false}
                    dictionaryProvider={dictionaryProvider}
                    onClose={noOp} // Cannot close when in-app
                    onViewAnnotationSettings={handleViewAnnotationSettings}
                    onOpenOverlay={handleOpenStatisticsOverlay}
                    onOpenInNewWindow={createStatisticsPopup}
                    sx={{ p: 2 }}
                />
            )}
            {!viewingAsbplayer && (
                <>
                    <CopyHistory
                        open={showCopyHistory || extensionRequestedLocation === 'mining-history'}
                        items={copyHistoryItems}
                        onClose={handleCloseCopyHistory}
                        onDelete={deleteCopyHistoryItem}
                        onDeleteAll={deleteAllCopyHistoryItems}
                        onAnki={handleAnki}
                        onClipAudio={handleClipAudio}
                        onDownloadImage={handleDownloadImage}
                    />
                    {subtitles === undefined ? (
                        <SidePanelHome
                            cloudUrl={settings.saviCloudUrl ?? ''}
                            extension={extension}
                            videoElementCount={videoElementCount}
                            onRetrySubtitles={
                                panelSession.subtitleRefreshFailed ? panelSession.retrySubtitles : undefined
                            }
                            miningHistoryCount={copyHistoryItems.length}
                            onLoadSubtitles={handleLoadSubtitles}
                            onShowMiningHistory={handleShowCopyHistory}
                            onOpenUserGuide={handleOpenUserGuide}
                        />
                    ) : (
                        <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
                            <SidePanelRecordingOverlay show={recordingAudio} />
                            <SidePanelTopControls
                                ref={topControlsRef}
                                show={showTopControls}
                                onLoadSubtitles={handleLoadSubtitles}
                                canDownloadSubtitles={canDownloadSubtitles}
                                onDownloadSubtitles={handleDownloadSubtitles}
                                onBulkExportSubtitles={handleBulkExportSubtitles}
                                disableBulkExport={recordingAudio}
                                onShowMiningHistory={handleShowCopyHistory}
                                miningHistoryCount={copyHistoryItems.length}
                                onShowStatistics={handleShowStatistics}
                            />
                            <Box sx={{ flex: 1, minHeight: 0, '& > div': { height: '100%' } }}>
                                <Player
                                    origin={browser.runtime.getURL('/sidepanel.html')}
                                    subtitles={subtitles}
                                    hideControls={true}
                                    showCopyButton={true}
                                    forceCompressedMode={true}
                                    subtitleReader={subtitleReader}
                                    dictionaryProvider={dictionaryProvider}
                                    settingsProvider={settingsProvider}
                                    settings={settings}
                                    playbackPreferences={playbackPreferences}
                                    onCopy={handleMineFromSubtitlePlayer}
                                    onError={handleError}
                                    onUnloadVideo={noOp}
                                    onLoaded={noOp}
                                    onTabSelected={noOp}
                                    onAnkiDialogRequest={noOp}
                                    onAnkiDialogRewind={noOp}
                                    onAppBarToggle={noOp}
                                    onHideSubtitlePlayer={noOp}
                                    onVideoPopOut={noOp}
                                    onPlayModeChangedViaBind={noOp}
                                    onSubtitles={setSubtitles}
                                    disabledSubtitleTracks={panelSession.disabledSubtitleTracks}
                                    toggleSubtitleTrackInList={panelSession.toggleSubtitleTrackInList}
                                    tab={syncedVideoTab}
                                    availableTabs={emptyArray}
                                    extension={extension}
                                    drawerOpen={false}
                                    appBarHidden={true}
                                    videoFullscreen={false}
                                    hideSubtitlePlayer={false}
                                    videoPopOut={false}
                                    disableKeyEvents={false}
                                    miningContext={miningContext}
                                    keyBinder={keyBinder}
                                />
                            </Box>
                            <StatisticsDrawer
                                mediaId={syncedVideoTab?.src}
                                open={statisticsOpen || extensionRequestedLocation === 'statistics'}
                                settings={settings}
                                showBackButton
                                hasSubtitles={subtitles !== undefined && subtitles.length > 0}
                                dictionaryProvider={dictionaryProvider}
                                onClose={handleCloseStatistics}
                                onMineWasRequested={uiTabRegistry.focusTabForMediaId}
                                onViewAnnotationSettings={handleViewAnnotationSettings}
                                onOpenOverlay={handleOpenStatisticsOverlay}
                                onOpenInNewWindow={createStatisticsPopup}
                                sx={{ p: 2 }}
                            />
                            <SidePanelBottomControls
                                disabled={currentTabId !== syncedVideoTab?.id}
                                onMineSubtitle={handleMineSubtitle}
                                postMineAction={settings.clickToMineDefaultAction}
                                emptySubtitleTrack={subtitles.length === 0}
                                audioRecordingEnabled={settings.streamingRecordMedia}
                                recordingAudio={recordingAudio}
                            />
                        </Box>
                    )}
                </>
            )}

            {/* Bulk Export Modal - rendered outside the main content to ensure it's always on top */}
            <BulkExportModal
                open={bulkOpen}
                currentIndex={bulkCurrent}
                totalItems={bulkTotal}
                onCancel={handleBulkExportCancel}
            />
        </div>
    );
}
