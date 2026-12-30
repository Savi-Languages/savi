import SettingsRadioGroup from './SettingsRadioGroup';
import SettingsConnectionRefresh from './SettingsConnectionRefresh';
import Button from '@mui/material/Button';
import FormControl from '@mui/material/FormControl';
import FormLabel from '@mui/material/FormLabel';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import Checkbox from '@mui/material/Checkbox';
import SettingsNumberField from './SettingsNumberField';
import SettingsTextField from './SettingsTextField';
import SettingsSwitch from './SettingsSwitch';
import {
    AsbplayerSettings,
    exportSettings,
    isTrackAutoCopyable,
    isTrackSeekable,
    PauseOnHoverMode,
    updateAutoCopyableTracksValue,
    updateSeekableTracksValue,
    validateSettings,
} from '@/lib/settings';
import { useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SubtitleHtml } from '@/lib';
import { WebSocketClient } from '@/lib/web-socket-client';
import SettingsSection from './SettingsSection';
import CompanionPlayerSettings from './CompanionPlayerSettings';
import { VideoSubtitleSplitBehavior } from '@/lib/settings';

function regexIsValid(regex: string) {
    try {
        new RegExp(regex.trim());
        return true;
    } catch (e) {
        return false;
    }
}

interface Props {
    settings: AsbplayerSettings;
    onSettingChanged: <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => Promise<void>;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    supportedLanguages: string[];
    insideApp?: boolean;
    extensionInstalled?: boolean;
    extensionSupportsPauseOnHover?: boolean;
    extensionSupportsSeekableTrackSetting?: boolean;
    extensionSupportsAutoCopyableTrackSetting?: boolean;
}

function TrackChoices({
    label,
    checked,
    onChange,
}: {
    label: string;
    checked: (index: number) => boolean;
    onChange: (index: number, enabled: boolean) => void;
}) {
    const { t } = useTranslation();
    return (
        <FormControl>
            <FormLabel component="legend">{label}</FormLabel>
            <FormGroup>
                {[0, 1, 2].map((index) => (
                    <FormControlLabel
                        key={index}
                        control={
                            <Checkbox
                                checked={checked(index)}
                                onChange={(event) => onChange(index, event.target.checked)}
                            />
                        }
                        label={t('settings.subtitleTrackChoice', { trackNumber: index + 1 })}
                    />
                ))}
            </FormGroup>
        </FormControl>
    );
}

const MiscSettingTab: React.FC<Props> = ({
    settings,
    onSettingChanged,
    onSettingsChanged,
    supportedLanguages,
    insideApp,
    extensionInstalled,
    extensionSupportsPauseOnHover,
    extensionSupportsSeekableTrackSetting,
    extensionSupportsAutoCopyableTrackSetting,
}) => {
    const { t } = useTranslation();
    const {
        themeType,
        videoSubtitleSplitBehavior,
        language,
        rememberSubtitleOffset,
        autoCopyCurrentSubtitle,
        seekableTracks,
        autoCopyableTracks,
        miningHistoryStorageLimit,
        subtitleRegexFilter,
        tabName,
        subtitleRegexFilterTextReplacement,
        subtitleHtml,
        convertNetflixRuby,
        pauseOnHoverMode,
        webSocketClientEnabled,
        webSocketServerUrl,
        subtitleAboveThumbnail,
        thumbnailPreview,
    } = settings;
    const validRegex = useMemo(() => regexIsValid(subtitleRegexFilter), [subtitleRegexFilter]);
    const [webSocketConnectionSucceeded, setWebSocketConnectionSucceeded] = useState<boolean>();
    const pingWebSocketServer = useCallback(() => {
        const client = new WebSocketClient();
        client
            .bind(webSocketServerUrl)
            .then(() => client.ping())
            .then(() => setWebSocketConnectionSucceeded(true))
            .catch((e) => {
                console.error(e);
                setWebSocketConnectionSucceeded(false);
            })
            .finally(() => client.unbind());
    }, [webSocketServerUrl]);
    useEffect(() => {
        if (webSocketClientEnabled && webSocketServerUrl) {
            pingWebSocketServer();
        }
    }, [pingWebSocketServer, webSocketClientEnabled, webSocketServerUrl]);

    let webSocketServerUrlHelperText: string | null | undefined = undefined;

    if (webSocketClientEnabled) {
        if (webSocketConnectionSucceeded) {
            webSocketServerUrlHelperText = t('info.connectionSucceeded');
        } else if (webSocketConnectionSucceeded === false) {
            webSocketServerUrlHelperText = t('info.connectionFailed');
        }
    }

    const settingsFileInputRef = useRef<HTMLInputElement>(null);
    const handleSettingsFileInputChange = useCallback(async () => {
        try {
            const file = settingsFileInputRef.current?.files?.[0];

            if (file === undefined) {
                return;
            }

            const importedSettings = JSON.parse(await file.text());
            const validatedSettings = validateSettings(importedSettings);
            onSettingsChanged(validatedSettings);
        } catch (e) {
            console.error(e);
        }
    }, [onSettingsChanged]);

    const handleImportSettings = useCallback(() => {
        settingsFileInputRef.current?.click();
    }, []);
    const handleExportSettings = useCallback(() => {
        exportSettings(settings);
    }, [settings]);

    return (
        <>
            <Stack spacing={1}>
                <SettingsSection>{t('settings.ui')}</SettingsSection>
                <SettingsRadioGroup
                    label={t('settings.theme')}
                    row
                    value={themeType}
                    onChange={(choice) => onSettingChanged('themeType', choice)}
                    options={[
                        { value: 'light', label: t('settings.themeLight') },
                        { value: 'dark', label: t('settings.themeDark') },
                    ]}
                />
                <SettingsTextField
                    select
                    label={t('settings.language')}
                    value={language}
                    color="primary"
                    onChange={(event) => onSettingChanged('language', event.target.value)}
                >
                    {supportedLanguages.map((s) => (
                        <MenuItem key={s} value={s}>
                            {s}
                        </MenuItem>
                    ))}
                </SettingsTextField>
                <SettingsSwitch
                    label={t('videoSubtitleSplitBehavior.autoMaximizeVideo')}
                    checked={videoSubtitleSplitBehavior === VideoSubtitleSplitBehavior.autoMaximizeVideo}
                    onChange={(checked) =>
                        onSettingChanged(
                            'videoSubtitleSplitBehavior',
                            checked
                                ? VideoSubtitleSplitBehavior.autoMaximizeVideo
                                : VideoSubtitleSplitBehavior.rememberSplitPosition
                        )
                    }
                />
                <SettingsSection>{t('settings.subtitles')}</SettingsSection>
                <SettingsSwitch
                    label={t('settings.rememberSubtitleOffset')}
                    checked={rememberSubtitleOffset}
                    onChange={(checked) => onSettingChanged('rememberSubtitleOffset', checked)}
                />
                <SettingsSwitch
                    label={t('settings.autoCopy')}
                    checked={autoCopyCurrentSubtitle}
                    onChange={(checked) => onSettingChanged('autoCopyCurrentSubtitle', checked)}
                />
                {(!extensionInstalled || extensionSupportsAutoCopyableTrackSetting) && (
                    <TrackChoices
                        label={t('settings.autoCopyableTracks')}
                        checked={(index) => isTrackAutoCopyable(autoCopyableTracks, index)}
                        onChange={(index, enabled) =>
                            onSettingChanged(
                                'autoCopyableTracks',
                                updateAutoCopyableTracksValue(autoCopyableTracks, index, enabled)
                            )
                        }
                    />
                )}
                {(!extensionInstalled || extensionSupportsSeekableTrackSetting) && (
                    <TrackChoices
                        label={t('settings.seekableTracks')}
                        checked={(index) => isTrackSeekable(seekableTracks, index)}
                        onChange={(index, enabled) =>
                            onSettingChanged(
                                'seekableTracks',
                                updateSeekableTracksValue(seekableTracks, index, enabled)
                            )
                        }
                    />
                )}
                {insideApp && (
                    <>
                        <SettingsSwitch
                            label={t('settings.thumbnailPreview')}
                            checked={thumbnailPreview}
                            onChange={() => onSettingChanged('thumbnailPreview', !thumbnailPreview)}
                        />
                        <SettingsSwitch
                            label={t('settings.subtitleAboveThumbnail')}
                            checked={subtitleAboveThumbnail}
                            onChange={() => onSettingChanged('subtitleAboveThumbnail', !subtitleAboveThumbnail)}
                            disabled={!thumbnailPreview}
                        />
                    </>
                )}
                <SettingsTextField
                    label={t('settings.subtitleRegexFilter')}
                    fullWidth
                    value={subtitleRegexFilter}
                    color="primary"
                    error={!validRegex}
                    helperText={validRegex ? undefined : 'Invalid regular expression'}
                    onChange={(event) => onSettingChanged('subtitleRegexFilter', event.target.value)}
                />
                <SettingsTextField
                    label={t('settings.subtitleRegexFilterTextReplacement')}
                    fullWidth
                    value={subtitleRegexFilterTextReplacement}
                    color="primary"
                    onChange={(event) => onSettingChanged('subtitleRegexFilterTextReplacement', event.target.value)}
                />
                <SettingsRadioGroup
                    label={t('settings.subtitleHtml')}
                    row
                    value={subtitleHtml}
                    onChange={(choice) => onSettingChanged('subtitleHtml', choice)}
                    options={[
                        { value: SubtitleHtml.remove, label: t('settings.subtitleHtmlRemove') },
                        { value: SubtitleHtml.render, label: t('settings.subtitleHtmlRender') },
                    ]}
                />
                <SettingsSwitch
                    label={t('settings.convertNetflixRuby')}
                    checked={convertNetflixRuby}
                    onChange={(checked) => onSettingChanged('convertNetflixRuby', checked)}
                />
                {(!extensionInstalled || extensionSupportsPauseOnHover) && (
                    <SettingsRadioGroup
                        label={t('settings.pauseOnHoverMode')}
                        labelComponent="legend"
                        value={pauseOnHoverMode}
                        onChange={(choice) => onSettingChanged('pauseOnHoverMode', choice)}
                        options={[
                            { value: PauseOnHoverMode.disabled, label: t('pauseOnHoverMode.disabled') },
                            { value: PauseOnHoverMode.inAndOut, label: t('pauseOnHoverMode.inAndOut') },
                            { value: PauseOnHoverMode.inNotOut, label: t('pauseOnHoverMode.inNotOut') },
                        ]}
                    />
                )}
                <SettingsSection>{t('settings.webSocketInterface')}</SettingsSection>
                <SettingsSwitch
                    label={t('settings.webSocketClientEnabled')}
                    checked={webSocketClientEnabled}
                    onChange={(checked) => onSettingChanged('webSocketClientEnabled', checked)}
                />
                <SettingsTextField
                    color="primary"
                    fullWidth
                    label={t('settings.webSocketServerUrl')}
                    value={webSocketServerUrl}
                    disabled={!webSocketClientEnabled}
                    onChange={(e) => onSettingChanged('webSocketServerUrl', e.target.value)}
                    error={webSocketClientEnabled && webSocketConnectionSucceeded === false}
                    helperText={webSocketServerUrlHelperText}
                    slotProps={{
                        input: {
                            endAdornment: <SettingsConnectionRefresh onRefresh={pingWebSocketServer} />,
                        },
                    }}
                />
                <SettingsSection>{t('settings.mining')}</SettingsSection>
                <SettingsNumberField
                    label={t('settings.miningHistoryStorageLimit')}
                    fullWidth
                    value={miningHistoryStorageLimit}
                    onChange={(value) => onSettingChanged('miningHistoryStorageLimit', value)}
                    min={0}
                    step={1}
                />
                {insideApp && (
                    <SettingsTextField
                        label={t('settings.tabName')}
                        fullWidth
                        value={tabName}
                        color="primary"
                        onChange={(event) => onSettingChanged('tabName', event.target.value)}
                    />
                )}
                <CompanionPlayerSettings
                    settings={settings}
                    onSettingChanged={onSettingChanged}
                    insideApp={insideApp}
                />
                <SettingsSection>{t('settings.title')}</SettingsSection>
                <Stack direction="row" spacing={1}>
                    <Button variant="contained" color="primary" style={{ flex: 1 }} onClick={handleImportSettings}>
                        {t('action.importSettings')}
                    </Button>
                    <Button variant="contained" color="primary" style={{ flex: 1 }} onClick={handleExportSettings}>
                        {t('action.exportSettings')}
                    </Button>
                </Stack>
            </Stack>
            <input
                ref={settingsFileInputRef}
                onChange={handleSettingsFileInputChange}
                type="file"
                accept=".json"
                multiple
                hidden
            />
        </>
    );
};

export default MiscSettingTab;
