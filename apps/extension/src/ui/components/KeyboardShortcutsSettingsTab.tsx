import { AsbplayerSettings, KeyBindName } from '@/lib/settings';
import { useTranslation } from 'react-i18next';
import Grid2 from '@mui/material/Grid2';
import Switch from '@mui/material/Switch';
import SettingsTextField from './SettingsTextField';
import { isFirefox } from '@/lib/browser-detection';
import React from 'react';
import { useMemo, useCallback } from 'react';
import KeyBindRelatedSetting from './KeyBindRelatedSetting';
import SettingsRadioGroup from './SettingsRadioGroup';
import { AutoPausePreference } from '@/lib';
import { type AllKeyNames, type KeyBindProperties, KeyBindField } from './shortcuts/KeyBindField';

interface Props {
    settings: AsbplayerSettings;
    onSettingChanged: <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => Promise<void>;
    chromeKeyBinds: { [key: string]: string | undefined };
    extensionInstalled?: boolean;
    extensionSupportsExportCardBind?: boolean;
    extensionSupportsSidePanel?: boolean;
    onOpenChromeExtensionShortcuts: () => void;
}

const KeyboardShortcutsSettingsTab: React.FC<Props> = ({
    settings,
    onSettingChanged,
    chromeKeyBinds,
    extensionInstalled,
    extensionSupportsExportCardBind,
    extensionSupportsSidePanel,
    onOpenChromeExtensionShortcuts,
}) => {
    const { t } = useTranslation();
    const {
        autoPausePreference,
        fastForwardModePlaybackRate,
        seekDuration,
        alwaysPlayOnSubtitleRepeat,
        speedChangeStep,
        keyBindSet,
    } = settings;
    const keyBindProperties = useMemo<{ [key in AllKeyNames]: KeyBindProperties }>(
        () => ({
            copySubtitle: { label: t('binds.copySubtitle')!, boundViaBrowser: true },
            ankiExport: { label: t('binds.ankiExport')!, boundViaBrowser: true },
            updateLastCard: {
                label: t('binds.updateLastCard')!,
                boundViaBrowser: true,
            },
            exportCard: {
                label: t('binds.exportCard')!,
                boundViaBrowser: true,
                hide: extensionInstalled && !extensionSupportsExportCardBind,
            },
            takeScreenshot: {
                label: t('binds.takeScreenshot')!,
                boundViaBrowser: true,
            },
            toggleRecording: {
                label: t('binds.extensionToggleRecording')!,
                boundViaBrowser: true,
            },
            selectSubtitleTrack: {
                label: t('binds.extensionSelectSubtitleTrack')!,
                boundViaBrowser: true,
                hide: !extensionInstalled,
            },
            toggleSidePanel: {
                label: t('binds.toggleSidePanel')!,
                boundViaBrowser: isFirefox,
                hide: !extensionInstalled || !extensionSupportsSidePanel,
            },
            togglePlay: { label: t('binds.togglePlay')!, boundViaBrowser: false },
            toggleAutoPause: {
                label: t('binds.toggleAutoPause')!,
                boundViaBrowser: false,
                additionalControl: (
                    <KeyBindRelatedSetting
                        label={t('settings.autoPausePreference')}
                        control={
                            <Grid2>
                                <SettingsRadioGroup<AutoPausePreference>
                                    row
                                    value={autoPausePreference}
                                    options={[
                                        {
                                            value: AutoPausePreference.atStart,
                                            label: t('settings.autoPauseAtSubtitleStart'),
                                        },
                                        {
                                            value: AutoPausePreference.atEnd,
                                            label: t('settings.autoPauseAtSubtitleEnd'),
                                        },
                                    ]}
                                    onChange={(value) => onSettingChanged('autoPausePreference', value)}
                                />
                            </Grid2>
                        }
                    />
                ),
            },
            toggleCondensedPlayback: { label: t('binds.toggleCondensedPlayback')!, boundViaBrowser: false },
            toggleFastForwardPlayback: {
                label: t('binds.toggleFastForwardPlayback')!,
                boundViaBrowser: false,
                additionalControl: (
                    <KeyBindRelatedSetting
                        label={t('settings.fastForwardModePlaybackRate')}
                        control={
                            <SettingsTextField
                                type="number"
                                fullWidth
                                value={fastForwardModePlaybackRate}
                                color="primary"
                                onChange={(event) =>
                                    onSettingChanged('fastForwardModePlaybackRate', Number(event.target.value))
                                }
                                slotProps={{
                                    htmlInput: {
                                        min: 0.1,
                                        max: 5,
                                        step: 0.1,
                                    },
                                }}
                            />
                        }
                    />
                ),
            },
            toggleRepeat: { label: t('binds.toggleRepeat')!, boundViaBrowser: false },
            toggleSubtitles: { label: t('binds.toggleSubtitles')!, boundViaBrowser: false },
            toggleVideoSubtitleTrack1: { label: t('binds.toggleVideoSubtitleTrack1')!, boundViaBrowser: false },
            toggleVideoSubtitleTrack2: { label: t('binds.toggleVideoSubtitleTrack2')!, boundViaBrowser: false },
            toggleVideoSubtitleTrack3: { label: t('binds.toggleVideoSubtitleTrack3')!, boundViaBrowser: false },
            toggleAsbplayerSubtitleTrack1: {
                label: t('binds.toggleAsbplayerSubtitleTrack1')!,
                boundViaBrowser: false,
            },
            toggleAsbplayerSubtitleTrack2: {
                label: t('binds.toggleAsbplayerSubtitleTrack2')!,
                boundViaBrowser: false,
            },
            toggleAsbplayerSubtitleTrack3: {
                label: t('binds.toggleAsbplayerSubtitleTrack3')!,
                boundViaBrowser: false,
            },
            unblurAsbplayerTrack1: {
                label: t('binds.unblurAsbplayerTrack', { trackNumber: 1 })!,
                boundViaBrowser: false,
            },
            unblurAsbplayerTrack2: {
                label: t('binds.unblurAsbplayerTrack', { trackNumber: 2 })!,
                boundViaBrowser: false,
            },
            unblurAsbplayerTrack3: {
                label: t('binds.unblurAsbplayerTrack', { trackNumber: 3 })!,
                boundViaBrowser: false,
            },
            seekBackward: { label: t('binds.seekBackward')!, boundViaBrowser: false },
            seekForward: {
                label: t('binds.seekForward')!,
                boundViaBrowser: false,
                additionalControl: (
                    <KeyBindRelatedSetting
                        label={t('settings.seekDuration')}
                        control={
                            <SettingsTextField
                                type="number"
                                size="small"
                                fullWidth
                                value={seekDuration}
                                color="primary"
                                onChange={(event) => onSettingChanged('seekDuration', Number(event.target.value))}
                                slotProps={{
                                    htmlInput: {
                                        min: 1,
                                        max: 60,
                                        step: 1,
                                    },
                                }}
                            />
                        }
                    />
                ),
            },
            seekToPreviousSubtitle: { label: t('binds.seekToPreviousSubtitle')!, boundViaBrowser: false },
            seekToNextSubtitle: { label: t('binds.seekToNextSubtitle')!, boundViaBrowser: false },
            seekToBeginningOfCurrentSubtitle: {
                label: t('binds.seekToBeginningOfCurrentOrPreviousSubtitle')!,
                boundViaBrowser: false,
                additionalControl: (
                    <KeyBindRelatedSetting
                        label={t('settings.alwaysPlayOnSubtitleRepeat')}
                        control={
                            <Switch
                                checked={alwaysPlayOnSubtitleRepeat}
                                onChange={(event) =>
                                    onSettingChanged('alwaysPlayOnSubtitleRepeat', event.target.checked)
                                }
                            />
                        }
                    />
                ),
            },
            adjustOffsetToPreviousSubtitle: {
                label: t('binds.adjustOffsetToPreviousSubtitle')!,
                boundViaBrowser: false,
            },
            adjustOffsetToNextSubtitle: {
                label: t('binds.adjustOffsetToNextSubtitle')!,
                boundViaBrowser: false,
            },
            increaseOffset: { label: t('binds.increaseOffset')!, boundViaBrowser: false },
            decreaseOffset: { label: t('binds.decreaseOffset')!, boundViaBrowser: false },
            resetOffset: { label: t('binds.resetOffset')!, boundViaBrowser: false },
            increasePlaybackRate: { label: t('binds.increasePlaybackRate')!, boundViaBrowser: false },
            decreasePlaybackRate: {
                label: t('binds.decreasePlaybackRate')!,
                boundViaBrowser: false,
                additionalControl: (
                    <KeyBindRelatedSetting
                        label={t('settings.speedChangeStep')}
                        control={
                            <SettingsTextField
                                type="number"
                                fullWidth
                                value={speedChangeStep}
                                color="primary"
                                onChange={(event) => onSettingChanged('speedChangeStep', Number(event.target.value))}
                                slotProps={{
                                    htmlInput: {
                                        min: 0.1,
                                        max: 1,
                                        step: 0.1,
                                    },
                                }}
                            />
                        }
                    />
                ),
            },
            moveBottomSubtitlesUp: {
                label: t('binds.moveBottomSubtitlesUp')!,
                boundViaBrowser: false,
            },
            moveBottomSubtitlesDown: {
                label: t('binds.moveBottomSubtitlesDown')!,
                boundViaBrowser: false,
            },
            moveTopSubtitlesUp: {
                label: t('binds.moveTopSubtitlesUp')!,
                boundViaBrowser: false,
            },
            moveTopSubtitlesDown: {
                label: t('binds.moveTopSubtitlesDown')!,
                boundViaBrowser: false,
            },
            markHoveredToken5: {
                label: t('binds.markHoveredToken', { tokenStatus: t('settings.dictionaryTokenStatus5') })!,
                boundViaBrowser: false,
            },
            markHoveredToken4: {
                label: t('binds.markHoveredToken', { tokenStatus: t('settings.dictionaryTokenStatus4') })!,
                boundViaBrowser: false,
            },
            markHoveredToken3: {
                label: t('binds.markHoveredToken', { tokenStatus: t('settings.dictionaryTokenStatus3') })!,
                boundViaBrowser: false,
            },
            markHoveredToken2: {
                label: t('binds.markHoveredToken', { tokenStatus: t('settings.dictionaryTokenStatus2') })!,
                boundViaBrowser: false,
            },
            markHoveredToken1: {
                label: t('binds.markHoveredToken', { tokenStatus: t('settings.dictionaryTokenStatus1') })!,
                boundViaBrowser: false,
            },
            markHoveredToken0: {
                label: t('binds.markHoveredToken', { tokenStatus: t('settings.dictionaryTokenStatus0') })!,
                boundViaBrowser: false,
            },
            toggleHoveredTokenIgnored: {
                label: t('binds.toggleHoveredTokenIgnored')!,
                boundViaBrowser: false,
            },
            openStatistics: {
                label: t('binds.openStatistics')!,
                boundViaBrowser: false,
            },
        }),
        [
            t,
            extensionInstalled,
            extensionSupportsSidePanel,
            extensionSupportsExportCardBind,
            onSettingChanged,
            seekDuration,
            alwaysPlayOnSubtitleRepeat,
            autoPausePreference,
            speedChangeStep,
            fastForwardModePlaybackRate,
        ]
    );

    const handleKeysChange = useCallback(
        (keys: string, keyBindName: KeyBindName) => {
            onSettingChanged('keyBindSet', { ...settings.keyBindSet, [keyBindName]: { keys } });
        },
        [settings.keyBindSet, onSettingChanged]
    );

    return Object.keys(keyBindProperties).map((key) => {
        const keyBindName = key as KeyBindName;
        const properties = keyBindProperties[keyBindName];

        if (properties.hide) {
            return null;
        }

        return (
            <div key={key}>
                <KeyBindField
                    key={key}
                    label={properties.label}
                    keys={
                        extensionInstalled && properties.boundViaBrowser
                            ? (chromeKeyBinds[keyBindName] ?? '')
                            : keyBindSet[keyBindName].keys
                    }
                    boundViaChrome={Boolean(extensionInstalled) && properties.boundViaBrowser}
                    onKeysChange={(keys) => handleKeysChange(keys, keyBindName)}
                    onOpenExtensionShortcuts={onOpenChromeExtensionShortcuts}
                />
                {properties.additionalControl}
            </div>
        );
    });
};

export default KeyboardShortcutsSettingsTab;
