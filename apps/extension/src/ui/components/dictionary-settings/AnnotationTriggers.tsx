import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import SettingsRadioGroup from '../SettingsRadioGroup';
import Checkbox from '@mui/material/Checkbox';
import MenuItem from '@mui/material/MenuItem';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import {
    TokenReadingAnnotation,
    TokenFrequencyAnnotation,
    TokenStatus,
    TokenState,
    DictionaryTrack,
} from '@/lib/settings';
import SettingsSwitch from '../SettingsSwitch';
import SettingsTextField from '../SettingsTextField';
import {
    legacyVideoHoverAnnotationKeys,
    tokenAnnotationOptionValues,
    tokenAnnotationSelection,
    tokenAnnotationSelectionFromOptionValues,
    tokenAnnotationSelectionOptionValues,
    tokenAnnotationStateOptionValue,
    tokenAnnotationStates,
    tokenAnnotationStatusOptionValue,
    tokenAnnotationStatusSelectionLabels,
    tokenAnnotationStatuses,
    tokenAnnotationTriggerOptions,
    withTokenAnnotationSelection,
    withTokenAnnotationsHoverEnabled,
} from './annotationConfig';
import type { TrackEditorProps } from './types';

interface AnnotationTriggersProps extends TrackEditorProps {
    supportsDictionaryTokenAnnotationConfig: boolean;
    dictionaryTokenPitchAccentUnderlineOverlineStyleWarning?: string;
}

export function AnnotationTriggers({
    selectedDictionary,
    updateTrack,
    supportsDictionaryTokenAnnotationConfig,
    dictionaryTokenPitchAccentUnderlineOverlineStyleWarning,
}: AnnotationTriggersProps) {
    const { t } = useTranslation();
    const tokenAnnotationStatusLabel = useCallback(
        (status: TokenStatus) => t(`settings.dictionaryTokenStatus${status}`),
        [t]
    );
    const tokenAnnotationStateLabel = useCallback(
        (state: TokenState) =>
            state === TokenState.IGNORED ? t('settings.dictionaryTokenStateIgnored') : String(state),
        [t]
    );
    const tokenAnnotationSelectOptions = useMemo(
        () =>
            tokenAnnotationStatuses
                .slice()
                .reverse()
                .map((status) => ({
                    value: tokenAnnotationStatusOptionValue(status),
                    label: tokenAnnotationStatusLabel(status),
                }))
                .concat(
                    tokenAnnotationStates.map((state) => ({
                        value: tokenAnnotationStateOptionValue(state),
                        label: tokenAnnotationStateLabel(state),
                    }))
                ),
        [tokenAnnotationStateLabel, tokenAnnotationStatusLabel]
    );

    const updateDictionaryTokenAnnotationStatusesAndStates = (
        annotation: (typeof tokenAnnotationTriggerOptions)[number]['annotation'],
        selection: ReturnType<typeof tokenAnnotationSelectionFromOptionValues>
    ) => {
        updateTrack({
            dictionaryTokenAnnotationConfig: withTokenAnnotationSelection(
                selectedDictionary.dictionaryTokenAnnotationConfig,
                annotation,
                selection
            ),
        });
    };

    return (
        <>
            {supportsDictionaryTokenAnnotationConfig &&
                tokenAnnotationTriggerOptions.map(({ annotation, labelKey }) => {
                    const value = tokenAnnotationSelectionOptionValues(
                        tokenAnnotationSelection(selectedDictionary.dictionaryTokenAnnotationConfig, annotation)
                    );
                    return (
                        <SettingsTextField
                            key={annotation}
                            select
                            fullWidth
                            color="primary"
                            variant="outlined"
                            size="small"
                            label={t(labelKey)!}
                            value={value}
                            helperText={
                                annotation === 'pitchAccent'
                                    ? dictionaryTokenPitchAccentUnderlineOverlineStyleWarning
                                    : undefined
                            }
                            SelectProps={{
                                multiple: true,
                                renderValue: (selected) => {
                                    const selectedValues = tokenAnnotationOptionValues(selected);
                                    const selection = tokenAnnotationSelectionFromOptionValues(selectedValues);
                                    const statusLabels = tokenAnnotationStatusSelectionLabels(
                                        selection.statuses,
                                        tokenAnnotationStatusLabel
                                    );
                                    const stateLabels = selection.states.map(tokenAnnotationStateLabel);
                                    return ([...statusLabels, ...stateLabels].join(', ') ||
                                        t('settings.dictionaryTokenReadingAnnotationNever'))!;
                                },
                            }}
                            onChange={(e) => {
                                const selectedValues = tokenAnnotationOptionValues(e.target.value);
                                updateDictionaryTokenAnnotationStatusesAndStates(
                                    annotation,
                                    tokenAnnotationSelectionFromOptionValues(selectedValues)
                                );
                            }}
                        >
                            {tokenAnnotationSelectOptions.map((option) => (
                                <MenuItem key={option.value} value={option.value}>
                                    <ListItemIcon>
                                        <Checkbox checked={value.includes(option.value)} />
                                    </ListItemIcon>
                                    <ListItemText primary={option.label} />
                                </MenuItem>
                            ))}
                        </SettingsTextField>
                    );
                })}
            {!supportsDictionaryTokenAnnotationConfig && (
                <>
                    <SettingsRadioGroup<DictionaryTrack['dictionaryTokenReadingAnnotation']>
                        labelComponent="legend"
                        label={t('settings.dictionaryTokenReadingAnnotation')}
                        value={selectedDictionary.dictionaryTokenReadingAnnotation}
                        options={[
                            {
                                value: TokenReadingAnnotation.ALWAYS,
                                label: t('settings.dictionaryTokenReadingAnnotationAlways'),
                            },
                            {
                                value: TokenReadingAnnotation.LEARNING_OR_BELOW,
                                label: t('settings.dictionaryTokenReadingAnnotationLearningOrBelow'),
                            },
                            {
                                value: TokenReadingAnnotation.UNKNOWN_OR_BELOW,
                                label: t('settings.dictionaryTokenReadingAnnotationUnknownOrBelow'),
                            },
                            {
                                value: TokenReadingAnnotation.NEVER,
                                label: t('settings.dictionaryTokenReadingAnnotationNever'),
                            },
                        ]}
                        onChange={(dictionaryTokenReadingAnnotation) =>
                            updateTrack({ dictionaryTokenReadingAnnotation })
                        }
                    />
                    <SettingsSwitch
                        label={t('settings.dictionaryDisplayIgnoredTokenReadings')}
                        checked={selectedDictionary.dictionaryDisplayIgnoredTokenReadings}
                        onChange={(checked) => {
                            updateTrack({ dictionaryDisplayIgnoredTokenReadings: checked });
                        }}
                    />
                    <SettingsRadioGroup<DictionaryTrack['dictionaryTokenFrequencyAnnotation']>
                        labelComponent="legend"
                        label={t('settings.dictionaryTokenFrequencyAnnotation')}
                        value={selectedDictionary.dictionaryTokenFrequencyAnnotation}
                        options={[
                            {
                                value: TokenFrequencyAnnotation.ALWAYS,
                                label: t('settings.dictionaryTokenFrequencyAnnotationAlways'),
                            },
                            {
                                value: TokenFrequencyAnnotation.UNCOLLECTED_ONLY,
                                label: t('settings.dictionaryTokenFrequencyAnnotationUncollectedOnly'),
                            },
                            {
                                value: TokenFrequencyAnnotation.NEVER,
                                label: t('settings.dictionaryTokenFrequencyAnnotationNever'),
                            },
                        ]}
                        onChange={(dictionaryTokenFrequencyAnnotation) =>
                            updateTrack({ dictionaryTokenFrequencyAnnotation })
                        }
                    />
                </>
            )}
            {!supportsDictionaryTokenAnnotationConfig && (
                <>
                    <SettingsSwitch
                        label={t('settings.dictionaryColorizeOnHoverOnly')}
                        checked={selectedDictionary.dictionaryColorizeOnHoverOnly}
                        onChange={(onHoverEnabled) => {
                            updateTrack({
                                dictionaryColorizeOnHoverOnly: onHoverEnabled,
                                dictionaryTokenAnnotationConfig: withTokenAnnotationsHoverEnabled(
                                    selectedDictionary.dictionaryTokenAnnotationConfig,
                                    'video',
                                    legacyVideoHoverAnnotationKeys,
                                    onHoverEnabled
                                ),
                            });
                        }}
                    />
                    <HighlightOnHoverSwitch selectedDictionary={selectedDictionary} updateTrack={updateTrack} />
                </>
            )}
        </>
    );
}

export function HighlightOnHoverSwitch({ selectedDictionary, updateTrack }: TrackEditorProps) {
    const { t } = useTranslation();
    return (
        <SettingsSwitch
            label={t('settings.dictionaryHighlightOnHover')}
            checked={selectedDictionary.dictionaryHighlightOnHover}
            onChange={(checked) => {
                updateTrack({ dictionaryHighlightOnHover: checked });
            }}
        />
    );
}
