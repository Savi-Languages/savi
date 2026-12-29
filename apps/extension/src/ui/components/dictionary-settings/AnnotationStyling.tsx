import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import SettingsRadioGroup from '../SettingsRadioGroup';
import InputAdornment from '@mui/material/InputAdornment';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { AsbplayerSettings, TokenStyling, TokenAnnotationConfigTarget } from '@/lib/settings';
import SwitchLabelWithHoverEffect from '../SwitchLabelWithHoverEffect';
import SettingsTextField from '../SettingsTextField';
import SettingsSection from '../SettingsSection';
import SettingsGroups from '../SettingsGroups';
import {
    tokenAnnotationHoverOptions,
    tokenAnnotationSizeOptions,
    tokenAnnotationTargets,
    withTokenAnnotationHoverEnabled,
    withTokenAnnotationSize,
} from './annotationConfig';
import { HighlightOnHoverSwitch } from './AnnotationTriggers';
import { TokenStatusStyling } from './TokenStatusStyling';
import type { TrackEditorProps } from './types';

interface AnnotationStylingProps extends TrackEditorProps {
    settings: AsbplayerSettings;
    selectedDictionaryTrack: number;
    supportsDictionaryTokenAnnotationConfig: boolean;
    supportsDictionaryTokenStatusDisplayAlpha: boolean;
    dictionaryTokenPitchAccentUnderlineOverlineStyleWarning?: string;
}

export function AnnotationStyling({
    selectedDictionary,
    updateTrack,
    settings,
    selectedDictionaryTrack,
    supportsDictionaryTokenAnnotationConfig,
    supportsDictionaryTokenStatusDisplayAlpha,
    dictionaryTokenPitchAccentUnderlineOverlineStyleWarning,
}: AnnotationStylingProps) {
    const { t } = useTranslation();
    const [tokenAnnotationTarget, setTokenAnnotationTarget] = useState<TokenAnnotationConfigTarget>('video');
    const selectedDictionaryShowThickness =
        selectedDictionary.dictionaryTokenStyling === TokenStyling.UNDERLINE ||
        selectedDictionary.dictionaryTokenStyling === TokenStyling.OVERLINE ||
        selectedDictionary.dictionaryTokenStyling === TokenStyling.OUTLINE;
    const dictionaryTokenStylingHelperText =
        dictionaryTokenPitchAccentUnderlineOverlineStyleWarning ??
        (selectedDictionary.dictionaryTokenStyling === TokenStyling.OUTLINE
            ? t('settings.dictionaryTokenStylingOutlineHelperText')
            : undefined);
    const selectedTokenAnnotationTargetIndex = tokenAnnotationTargets.findIndex(
        ({ target }) => target === tokenAnnotationTarget
    );

    const updateDictionaryTokenHoverAnnotation = (
        target: TokenAnnotationConfigTarget,
        annotation: (typeof tokenAnnotationHoverOptions)[number]['annotation'],
        onHoverEnabled: boolean
    ) => {
        updateTrack({
            dictionaryTokenAnnotationConfig: withTokenAnnotationHoverEnabled(
                selectedDictionary.dictionaryTokenAnnotationConfig,
                target,
                annotation,
                onHoverEnabled
            ),
        });
    };
    const updateDictionaryTokenAnnotationSize = (
        target: TokenAnnotationConfigTarget,
        annotation: (typeof tokenAnnotationSizeOptions)[number]['annotation'],
        size: number
    ) => {
        updateTrack({
            dictionaryTokenAnnotationConfig: withTokenAnnotationSize(
                selectedDictionary.dictionaryTokenAnnotationConfig,
                target,
                annotation,
                size
            ),
        });
    };

    return (
        <>
            <SettingsSection>{t('settings.styling')}</SettingsSection>
            <SettingsRadioGroup<TokenStyling>
                labelComponent="legend"
                label={t('settings.dictionaryTokenStyling')}
                value={selectedDictionary.dictionaryTokenStyling}
                onChange={(dictionaryTokenStyling) => updateTrack({ dictionaryTokenStyling })}
                options={[
                    { value: TokenStyling.TEXT, label: t('settings.dictionaryTokenStylingText') },
                    { value: TokenStyling.BACKGROUND, label: t('settings.dictionaryTokenStylingBackground') },
                    { value: TokenStyling.UNDERLINE, label: t('settings.dictionaryTokenStylingUnderline') },
                    { value: TokenStyling.OVERLINE, label: t('settings.dictionaryTokenStylingOverline') },
                    { value: TokenStyling.OUTLINE, label: t('settings.dictionaryTokenStylingOutline') },
                ]}
            >
                {dictionaryTokenStylingHelperText && (
                    <Typography variant="caption" color="textSecondary">
                        {dictionaryTokenStylingHelperText}
                    </Typography>
                )}
            </SettingsRadioGroup>
            {selectedDictionaryShowThickness && (
                <SettingsTextField
                    type="number"
                    label={t('settings.dictionaryTokenStylingThickness')}
                    fullWidth
                    value={selectedDictionary.dictionaryTokenStylingThickness}
                    color="primary"
                    onChange={(e) => {
                        updateTrack({ dictionaryTokenStylingThickness: Number(e.target.value) });
                    }}
                    slotProps={{
                        htmlInput: {
                            min: 0.1,
                            step: 0.1,
                        },
                        input: {
                            endAdornment: <InputAdornment position="end">px</InputAdornment>,
                        },
                    }}
                />
            )}
            {supportsDictionaryTokenAnnotationConfig && (
                <>
                    <HighlightOnHoverSwitch selectedDictionary={selectedDictionary} updateTrack={updateTrack} />
                    <SettingsGroups
                        groupLabels={tokenAnnotationTargets.map(({ labelKey }) => t(labelKey))}
                        selectedGroupIndex={selectedTokenAnnotationTargetIndex}
                        onGroupSelected={(index) => setTokenAnnotationTarget(tokenAnnotationTargets[index].target)}
                    >
                        {tokenAnnotationHoverOptions.map(({ annotation, labelKey }) => (
                            <SwitchLabelWithHoverEffect
                                key={annotation}
                                control={
                                    <Switch
                                        checked={
                                            selectedDictionary.dictionaryTokenAnnotationConfig[tokenAnnotationTarget][
                                                annotation
                                            ].onHoverEnabled
                                        }
                                        onChange={(e) =>
                                            updateDictionaryTokenHoverAnnotation(
                                                tokenAnnotationTarget,
                                                annotation,
                                                e.target.checked
                                            )
                                        }
                                    />
                                }
                                label={t(labelKey)}
                                labelPlacement="start"
                            />
                        ))}
                        {tokenAnnotationSizeOptions.map(({ annotation, labelKey }) => (
                            <Stack
                                key={annotation}
                                direction="row"
                                spacing={1}
                                sx={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    width: '100%',
                                }}
                            >
                                <Typography sx={{ minWidth: 'min(50%,110px)' }}>{t(labelKey)}</Typography>
                                <div style={{ flexGrow: 1 }} />
                                <div style={{ width: 'min(50%,110px)', flexShrink: 0 }}>
                                    <SettingsTextField
                                        type="number"
                                        size="small"
                                        value={
                                            selectedDictionary.dictionaryTokenAnnotationConfig[tokenAnnotationTarget][
                                                annotation
                                            ].size
                                        }
                                        onChange={(e) =>
                                            updateDictionaryTokenAnnotationSize(
                                                tokenAnnotationTarget,
                                                annotation,
                                                Number(e.target.value)
                                            )
                                        }
                                        slotProps={{
                                            htmlInput: {
                                                min: 0.1,
                                                step: 0.1,
                                            },
                                            input: {
                                                endAdornment: <InputAdornment position="end">em</InputAdornment>,
                                            },
                                        }}
                                    />
                                </div>
                            </Stack>
                        ))}
                    </SettingsGroups>
                </>
            )}
            <TokenStatusStyling
                selectedDictionary={selectedDictionary}
                updateTrack={updateTrack}
                settings={settings}
                selectedDictionaryTrack={selectedDictionaryTrack}
                tokenAnnotationTarget={tokenAnnotationTarget}
                supportsDictionaryTokenStatusDisplayAlpha={supportsDictionaryTokenStatusDisplayAlpha}
            />
        </>
    );
}
