import { useExtensionSurfaceSettings } from '../hooks/use-extension-surface-settings';
import ExtensionTheme from './ExtensionTheme';
import Statistics from '@/ui/components/Statistics';
import { createTheme } from '@/lib/theme';
import { useI18n } from '../hooks/use-i18n';
import Paper from '@mui/material/Paper';
import { useCallback, useMemo } from 'react';
import { uiTabRegistry, useLastMediaId, useMediaId } from '../hooks/use-media-id';
import { Command, OpenStatisticsOverlayMessage } from '@/lib';
import { useCurrentTabId } from '../hooks/use-current-tab-id';

const StatisticsUi = () => {
    const { dictionaryProvider, settings } =
        useExtensionSurfaceSettings('statisticsPopup');
    const theme = useMemo(() => settings && createTheme(settings.themeType), [settings]);

    const handleViewAnnotationSettings = useCallback(async () => {
        await browser.tabs.create({
            url: `${browser.runtime.getURL('/options.html')}#annotation`,
            active: true,
        });
        window.close();
    }, []);
    const handleOpenStatisticsOverlay = useCallback((mediaId: string) => {
        const command: Command<OpenStatisticsOverlayMessage> = {
            sender: 'asbplayerv2',
            message: {
                command: 'open-statistics-overlay',
                mediaId,
                force: true,
            },
        };
        browser.runtime.sendMessage(command);
    }, []);
    const currentTabId = useCurrentTabId();
    const currentMediaIdWithSubtitles = useMediaId({
        whereAsbplayer: (a) => a.tab?.id === currentTabId,
        whereVideoElement: (v) => v.id === currentTabId,
    });
    const fallbackMediaIdWithSubtitles = useLastMediaId();
    const mediaIdWithSubtitles = currentMediaIdWithSubtitles ?? fallbackMediaIdWithSubtitles;

    const { initialized: i18nInitialized } = useI18n({ language: settings?.language ?? 'en' });

    if (!settings || theme === undefined || !i18nInitialized) {
        return null;
    }

    return (
        <ExtensionTheme theme={theme}>
            <Paper square sx={{ display: 'flex', width: '100vw', height: '100vh', overflowY: 'scroll' }}>
                <Statistics
                    mediaId={mediaIdWithSubtitles}
                    dictionaryProvider={dictionaryProvider}
                    settings={settings}
                    hasSubtitles={mediaIdWithSubtitles !== undefined}
                    contentPadding={1}
                    onSeekWasRequested={uiTabRegistry.focusTabForMediaId}
                    onMineWasRequested={uiTabRegistry.focusTabForMediaId}
                    onViewAnnotationSettings={handleViewAnnotationSettings}
                    onOpenOverlay={handleOpenStatisticsOverlay}
                    sx={{ m: 2, width: '100%', flexGrow: 1 }}
                />
            </Paper>
        </ExtensionTheme>
    );
};

export default StatisticsUi;
