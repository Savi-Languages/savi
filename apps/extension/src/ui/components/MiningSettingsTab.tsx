import SettingsRadioGroup from './SettingsRadioGroup';
import SettingsNumberField from './SettingsNumberField';
import TextField from './SettingsTextField';
import React from 'react';
import { useScreenshotDelayInput } from './useScreenshotDelayInput';
import { useTranslation } from 'react-i18next';
import MenuItem from '@mui/material/MenuItem';
import SettingsSwitch from './SettingsSwitch';
import { isWebmMediaFragmentSupported, PostMineAction, PostMinePlayback } from '@/lib';
import { AsbplayerSettings } from '@/lib/settings';
import Stack from '@mui/material/Stack';
import SettingsSection from './SettingsSection';

interface Props {
    settings: AsbplayerSettings;
    onSettingChanged: <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => Promise<void>;
    showWebmMediaFragmentSettings?: boolean;
}

const MiningSettingsTab: React.FC<Props> = ({ settings, onSettingChanged, showWebmMediaFragmentSettings = true }) => {
    const { t } = useTranslation();
    const webmCaptureSupported = showWebmMediaFragmentSettings && isWebmMediaFragmentSupported();
    const {
        audioPaddingStart,
        audioPaddingEnd,
        maxImageWidth,
        maxImageHeight,
        mediaFragmentFormat,
        mediaFragmentTrimStart,
        mediaFragmentTrimEnd,
        mediaFragmentMaxClipLength,
        streamingScreenshotDelay,
        surroundingSubtitlesCountRadius,
        surroundingSubtitlesTimeRadius,
        clickToMineDefaultAction,
        postMiningPlaybackState,
        recordWithAudioPlayback,
        preferMp3,
        copyToClipboardOnMine,
    } = settings;
    const screenshotDelayInput = useScreenshotDelayInput(streamingScreenshotDelay, (value) =>
        onSettingChanged('streamingScreenshotDelay', value)
    );

    return (
        <Stack spacing={1}>
            <SettingsRadioGroup
                label={t('settings.clickToMineDefaultAction')}
                labelComponent="legend"
                value={clickToMineDefaultAction}
                onChange={(choice) => onSettingChanged('clickToMineDefaultAction', choice)}
                options={[
                    { value: PostMineAction.showAnkiDialog, label: t('postMineAction.showAnkiDialog') },
                    { value: PostMineAction.updateLastCard, label: t('postMineAction.updateLastCard') },
                    { value: PostMineAction.showUpdateCardDialog, label: t('postMineAction.showUpdateCardDialog') },
                    { value: PostMineAction.exportCard, label: t('postMineAction.exportCard') },
                    { value: PostMineAction.none, label: t('postMineAction.none') },
                ]}
            />

            <SettingsRadioGroup
                label={t('settings.postMinePlayback')}
                labelComponent="legend"
                value={postMiningPlaybackState}
                onChange={(choice) => onSettingChanged('postMiningPlaybackState', choice)}
                options={[
                    { value: PostMinePlayback.remember, label: t('postMinePlayback.remember') },
                    { value: PostMinePlayback.play, label: t('postMinePlayback.play') },
                    { value: PostMinePlayback.pause, label: t('postMinePlayback.pause') },
                ]}
            />
            <SettingsSwitch
                label={t('settings.copyOnMine')}
                checked={copyToClipboardOnMine}
                onChange={(checked) => onSettingChanged('copyToClipboardOnMine', checked)}
            />
            <SettingsSection>{t('settings.audio')}</SettingsSection>
            <SettingsSwitch
                label={t('settings.recordWithAudioPlayback')}
                checked={recordWithAudioPlayback}
                onChange={(checked) => onSettingChanged('recordWithAudioPlayback', checked)}
            />
            <SettingsSwitch
                label={t('settings.mp3Preference')}
                checked={preferMp3}
                onChange={(checked) => onSettingChanged('preferMp3', checked)}
            />

            <SettingsNumberField
                label={t('settings.audioPaddingStart')}
                fullWidth
                value={audioPaddingStart}
                onChange={(value) => onSettingChanged('audioPaddingStart', value)}
                min={0}
                step={1}
                unit="ms"
            />
            <SettingsNumberField
                label={t('settings.audioPaddingEnd')}
                fullWidth
                value={audioPaddingEnd}
                onChange={(value) => onSettingChanged('audioPaddingEnd', value)}
                step={1}
                min={0}
                unit="ms"
            />
            <SettingsSection>{t('settings.screenshots')}</SettingsSection>
            {showWebmMediaFragmentSettings && webmCaptureSupported && (
                <TextField
                    select
                    fullWidth
                    label={t('settings.mediaFragmentCaptureFormat')}
                    value={mediaFragmentFormat}
                    onChange={(event) =>
                        onSettingChanged(
                            'mediaFragmentFormat',
                            event.target.value as AsbplayerSettings['mediaFragmentFormat']
                        )
                    }
                >
                    <MenuItem value="jpeg">{t('settings.mediaFragmentFormatScreenshot')}</MenuItem>
                    <MenuItem value="webm">{t('settings.mediaFragmentFormatVideoClip')}</MenuItem>
                </TextField>
            )}
            <SettingsNumberField
                label={t('settings.maxImageWidth')}
                fullWidth
                value={maxImageWidth}
                onChange={(value) => onSettingChanged('maxImageWidth', value)}
                min={0}
                step={1}
            />
            <SettingsNumberField
                label={t('settings.maxImageHeight')}
                fullWidth
                value={maxImageHeight}
                onChange={(value) => onSettingChanged('maxImageHeight', value)}
                min={0}
                step={1}
            />
            {showWebmMediaFragmentSettings && mediaFragmentFormat === 'webm' && webmCaptureSupported && (
                <>
                    <SettingsNumberField
                        label={t('settings.mediaFragmentTrimStart')}
                        fullWidth
                        value={mediaFragmentTrimStart}
                        onChange={(value) => onSettingChanged('mediaFragmentTrimStart', value)}
                        step={100}
                        unit="ms"
                    />
                    <SettingsNumberField
                        label={t('settings.mediaFragmentTrimEnd')}
                        fullWidth
                        value={mediaFragmentTrimEnd}
                        onChange={(value) => onSettingChanged('mediaFragmentTrimEnd', value)}
                        step={100}
                        unit="ms"
                    />
                    <SettingsNumberField
                        label={t('settings.mediaFragmentMaxClipLength')}
                        fullWidth
                        value={mediaFragmentMaxClipLength}
                        onChange={(value) => onSettingChanged('mediaFragmentMaxClipLength', value)}
                        min={0}
                        step={1000}
                        unit="ms"
                    />
                </>
            )}
            {(!showWebmMediaFragmentSettings || mediaFragmentFormat === 'jpeg') && (
                <SettingsNumberField
                    label={t('extension.settings.screenshotCaptureDelay')}
                    fullWidth
                    {...screenshotDelayInput}
                    step={100}
                    unit="ms"
                />
            )}
            <SettingsSection>{t('settings.exportDialog')}</SettingsSection>
            <SettingsNumberField
                label={t('settings.surroundingSubtitlesCountRadius')}
                fullWidth
                value={surroundingSubtitlesCountRadius}
                onChange={(value) => onSettingChanged('surroundingSubtitlesCountRadius', value)}
                min={1}
                step={1}
            />
            <SettingsNumberField
                label={t('settings.surroundingSubtitlesTimeRadius')}
                fullWidth
                value={surroundingSubtitlesTimeRadius}
                onChange={(value) => onSettingChanged('surroundingSubtitlesTimeRadius', value)}
                min={0}
                step={1}
                unit="ms"
            />
        </Stack>
    );
};

export default MiningSettingsTab;
