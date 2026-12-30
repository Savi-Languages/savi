import SettingsNumberField from './SettingsNumberField';
import Stack from '@mui/material/Stack';
import TableContainer from '@mui/material/TableContainer';
import Table from '@mui/material/Table';
import TableBody from '@mui/material/TableBody';
import TableRowWithHoverEffect from './TableRowWithHoverEffect';
import TableCell from '@mui/material/TableCell';
import SettingsSwitch from './SettingsSwitch';
import { useTranslation } from 'react-i18next';
import { AsbplayerSettings, Page, PageSettings, YoutubePage } from '@/lib/settings';
import Paper from '@mui/material/Paper';
import { pageMetadata } from '@/lib/pages';
import Badge from '@mui/material/Badge';
import IconButton from '@mui/material/IconButton';
import TuneIcon from '@mui/icons-material/Tune';
import { PageConfigMap } from './SettingsForm';
import { useState } from 'react';
import PageSettingsForm from './PageSettingsForm';
import SettingsSection from './SettingsSection';

const pageSettingsHasModifications = (page: Page) => {
    return (
        page.overrides !== undefined ||
        page.additionalHosts !== undefined ||
        (page as YoutubePage).targetLanguages !== undefined
    );
};

interface Props {
    settings: AsbplayerSettings;
    onSettingChanged: <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => Promise<void>;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    insideApp?: boolean;
    extensionSupportsOverlay?: boolean;
    extensionSupportsPageSettings?: boolean;
    pageConfigs?: PageConfigMap;
}

const StreamingVideoSettingsTab: React.FC<Props> = ({
    settings,
    onSettingChanged,
    onSettingsChanged,
    extensionSupportsOverlay,
    extensionSupportsPageSettings,
    pageConfigs,
}) => {
    const { t } = useTranslation();
    const {
        streamingEnableOverlay,
        streamingDisplaySubtitles,
        streamingRecordMedia,
        streamingTakeScreenshot,
        streamingCleanScreenshot,
        streamingCropScreenshot,
        streamingSubsDragAndDrop,
        streamingAutoSync,
        streamingAutoSyncPromptOnFailure,
        streamingCondensedPlaybackMinimumSkipIntervalMs,
        streamingPages,
    } = settings;
    const [pageSettingsFormKey, setPageSettingsFormKey] = useState<keyof PageSettings>('netflix');
    const [pageSettingsFormOpen, setPageSettingsFormOpen] = useState<boolean>(false);
    return (
        <>
            {extensionSupportsPageSettings && pageConfigs && pageSettingsFormKey && (
                <PageSettingsForm
                    open={pageSettingsFormOpen}
                    pageKey={pageSettingsFormKey}
                    page={settings.streamingPages[pageSettingsFormKey]}
                    hasModifications={pageSettingsHasModifications(settings.streamingPages[pageSettingsFormKey])}
                    defaultPageConfig={pageConfigs[pageSettingsFormKey]}
                    onClose={() => setPageSettingsFormOpen(false)}
                    onPageChanged={(key, page) =>
                        onSettingsChanged({ streamingPages: { ...streamingPages, [key]: page } })
                    }
                />
            )}
            <Stack spacing={1}>
                <SettingsSection>{t('settings.ui')}</SettingsSection>
                {extensionSupportsOverlay && (
                    <SettingsSwitch
                        label={t('extension.settings.enableOverlay')}
                        checked={streamingEnableOverlay}
                        onChange={(checked) => onSettingChanged('streamingEnableOverlay', checked)}
                    />
                )}
                <SettingsSwitch
                    label={t('extension.settings.displaySubtitles')}
                    checked={streamingDisplaySubtitles}
                    onChange={(checked) => onSettingChanged('streamingDisplaySubtitles', checked)}
                />
                <SettingsSection>{t('settings.mining')}</SettingsSection>
                <SettingsSwitch
                    label={t('extension.settings.recordAudio')}
                    checked={streamingRecordMedia}
                    onChange={(checked) => onSettingChanged('streamingRecordMedia', checked)}
                />
                <SettingsSwitch
                    label={t('extension.settings.takeScreenshot')}
                    checked={streamingTakeScreenshot}
                    onChange={(checked) => onSettingChanged('streamingTakeScreenshot', checked)}
                />
                <SettingsSwitch
                    label={t('extension.settings.cleanScreenshot')}
                    checked={streamingCleanScreenshot}
                    onChange={(checked) => onSettingChanged('streamingCleanScreenshot', checked)}
                />
                <SettingsSwitch
                    label={t('extension.settings.cropScreenshot')}
                    checked={streamingCropScreenshot}
                    onChange={(checked) => onSettingChanged('streamingCropScreenshot', checked)}
                />
                <SettingsSection>{t('settings.subtitles')}</SettingsSection>
                <SettingsSwitch
                    label={t('extension.settings.dragAndDrop')}
                    checked={streamingSubsDragAndDrop}
                    onChange={(checked) => onSettingChanged('streamingSubsDragAndDrop', checked)}
                />
                <SettingsSwitch
                    label={t('extension.settings.autoLoadDetectedSubs')}
                    checked={streamingAutoSync}
                    onChange={(checked) => onSettingChanged('streamingAutoSync', checked)}
                />
                <SettingsSwitch
                    label={t('extension.settings.autoLoadDetectedSubsFailure')}
                    checked={streamingAutoSyncPromptOnFailure}
                    onChange={(checked) => onSettingChanged('streamingAutoSyncPromptOnFailure', checked)}
                />
                <SettingsSection>{t('settings.misc')}</SettingsSection>
                <SettingsNumberField
                    fullWidth
                    label={t('extension.settings.condensedPlaybackMinSkipInterval')}
                    value={streamingCondensedPlaybackMinimumSkipIntervalMs}
                    onChange={(value) => onSettingChanged('streamingCondensedPlaybackMinimumSkipIntervalMs', value)}
                    min={0}
                    step={1}
                    unit="ms"
                />
                {pageConfigs && (
                    <>
                        <SettingsSection>{t('settings.pages')}</SettingsSection>
                        <TableContainer variant="outlined" component={Paper} style={{ height: 'auto' }}>
                            <Table>
                                <TableBody>
                                    {Object.keys(pageConfigs).map((key) => {
                                        const pageKey = key as keyof PageSettings;
                                        const metadata = pageMetadata[pageKey];
                                        const page = settings.streamingPages[pageKey];

                                        if (metadata === undefined || page === undefined) {
                                            // Can happen if extension supports more pages than this version of the app
                                            return null;
                                        }

                                        return (
                                            <TableRowWithHoverEffect
                                                key={key}
                                                onClick={() => {
                                                    setPageSettingsFormKey(pageKey);
                                                    setPageSettingsFormOpen(true);
                                                }}
                                            >
                                                <TableCell
                                                    sx={{
                                                        width: 48,
                                                        background: `url(${pageConfigs[pageKey].faviconUrl})`,
                                                        backgroundRepeat: 'no-repeat',
                                                        backgroundPosition: '75%',
                                                        backgroundSize: 24,
                                                    }}
                                                />
                                                <TableCell align="left">{metadata.title}</TableCell>
                                                <TableCell align="right">
                                                    <Badge
                                                        invisible={!pageSettingsHasModifications(page)}
                                                        color="warning"
                                                        badgeContent=" "
                                                        variant="dot"
                                                    >
                                                        <IconButton>
                                                            <TuneIcon />
                                                        </IconButton>
                                                    </Badge>
                                                </TableCell>
                                            </TableRowWithHoverEffect>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        </TableContainer>
                    </>
                )}
            </Stack>
        </>
    );
};

export default StreamingVideoSettingsTab;
