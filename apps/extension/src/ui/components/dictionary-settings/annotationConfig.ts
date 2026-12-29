import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
    TokenStyling,
    NUM_TOKEN_STATUSES,
    NUM_TOKEN_STATES,
    TokenStatus,
    TokenState,
    DictionaryTrack,
    TokenAnnotationTriggerOptions,
    EnabledAnnotations,
    TokenAnnotationConfigTarget,
} from '@/lib/settings';

type DictionaryTokenAnnotationConfig = DictionaryTrack['dictionaryTokenAnnotationConfig'];
type TokenAnnotationHoverKey = keyof EnabledAnnotations;
type TokenAnnotationSizeKey = Exclude<TokenAnnotationHoverKey, 'color'>;
type TokenAnnotationTriggerKey = keyof TokenAnnotationTriggerOptions;
type TokenAnnotationSelection = {
    statuses: TokenStatus[];
    states: TokenState[];
};

export const tokenAnnotationStatuses = [...Array(NUM_TOKEN_STATUSES).keys()] as TokenStatus[];
export const tokenAnnotationStates = [...Array(NUM_TOKEN_STATES).keys()] as TokenState[];
export const tokenAnnotationTargets: { target: TokenAnnotationConfigTarget; labelKey: string }[] = [
    { target: 'video', labelKey: 'settings.dictionaryTokenAnnotationTargetVideo' },
    { target: 'subtitlePlayer', labelKey: 'settings.dictionaryTokenAnnotationTargetSubtitlePlayer' },
];
export const tokenAnnotationHoverOptions: { annotation: TokenAnnotationHoverKey; labelKey: string }[] = [
    { annotation: 'color', labelKey: 'settings.dictionaryTokenAnnotationHoverColor' },
    { annotation: 'reading', labelKey: 'settings.dictionaryTokenAnnotationHoverReading' },
    { annotation: 'frequency', labelKey: 'settings.dictionaryTokenAnnotationHoverFrequency' },
    { annotation: 'pitchAccent', labelKey: 'settings.dictionaryTokenAnnotationHoverPitchAccent' },
];
export const tokenAnnotationSizeOptions: { annotation: TokenAnnotationSizeKey; labelKey: string }[] = [
    { annotation: 'reading', labelKey: 'settings.dictionaryTokenAnnotationReadingSize' },
    { annotation: 'frequency', labelKey: 'settings.dictionaryTokenAnnotationFrequencySize' },
    { annotation: 'pitchAccent', labelKey: 'settings.dictionaryTokenAnnotationPitchAccentSize' },
];
export const tokenAnnotationTriggerOptions: { annotation: TokenAnnotationTriggerKey; labelKey: string }[] = [
    { annotation: 'reading', labelKey: 'settings.dictionaryTokenReadingAnnotation' },
    { annotation: 'frequency', labelKey: 'settings.dictionaryTokenFrequencyAnnotation' },
    { annotation: 'pitchAccent', labelKey: 'settings.dictionaryTokenPitchAccentAnnotation' },
];
export const legacyVideoHoverAnnotationKeys: TokenAnnotationHoverKey[] = ['color', 'reading', 'frequency'];

export const tokenAnnotationStatusOptionValue = (status: TokenStatus) => status;
export const tokenAnnotationStateOptionValue = (state: TokenState) => NUM_TOKEN_STATUSES + state;
export const tokenAnnotationOptionValues = (value: unknown): number[] => {
    if (Array.isArray(value)) return value.map(Number).filter(Number.isFinite);
    if (typeof value === 'string' && value.length === 0) return [];
    if (typeof value === 'string') return value.split(',').map(Number).filter(Number.isFinite);
    return [];
};
export const tokenAnnotationSelectionFromOptionValues = (values: number[]): TokenAnnotationSelection => ({
    statuses: tokenAnnotationStatuses.filter((status) => values.includes(tokenAnnotationStatusOptionValue(status))),
    states: tokenAnnotationStates.filter((state) => values.includes(tokenAnnotationStateOptionValue(state))),
});
export const tokenAnnotationSelectionOptionValues = ({ statuses, states }: TokenAnnotationSelection): number[] => [
    ...statuses.map((status) => tokenAnnotationStatusOptionValue(status)),
    ...states.map((state) => tokenAnnotationStateOptionValue(state)),
];
export const tokenAnnotationSelection = (
    config: DictionaryTokenAnnotationConfig,
    annotation: TokenAnnotationTriggerKey
): TokenAnnotationSelection => ({
    statuses: tokenAnnotationStatuses.filter((status) => config.onStatuses[status][annotation]),
    states: tokenAnnotationStates.filter((state) => config.onStates[state][annotation]),
});

export const tokenAnnotationStatusSelectionLabels = (
    statuses: TokenStatus[],
    statusLabel: (status: TokenStatus) => string
): string[] => {
    const sortedStatuses = Array.from(new Set(statuses)).sort((lhs, rhs) => lhs - rhs);
    const labels: string[] = [];

    for (let blockStart = 0; blockStart < sortedStatuses.length; ) {
        let blockEnd = blockStart;
        while (blockEnd + 1 < sortedStatuses.length && sortedStatuses[blockEnd + 1] === sortedStatuses[blockEnd] + 1) {
            ++blockEnd;
        }

        if (blockEnd - blockStart + 1 >= 3) {
            labels.push(`${statusLabel(sortedStatuses[blockStart])} \u2192 ${statusLabel(sortedStatuses[blockEnd])}`);
        } else {
            for (let i = blockStart; i <= blockEnd; ++i) labels.push(statusLabel(sortedStatuses[i]));
        }
        blockStart = blockEnd + 1;
    }

    return labels;
};

export const withTokenAnnotationHoverEnabled = (
    config: DictionaryTokenAnnotationConfig,
    target: TokenAnnotationConfigTarget,
    annotation: TokenAnnotationHoverKey,
    onHoverEnabled: boolean
): DictionaryTokenAnnotationConfig => ({
    ...config,
    [target]: {
        ...config[target],
        [annotation]: {
            ...config[target][annotation],
            onHoverEnabled,
        },
    },
});

export const withTokenAnnotationsHoverEnabled = (
    config: DictionaryTokenAnnotationConfig,
    target: TokenAnnotationConfigTarget,
    annotations: TokenAnnotationHoverKey[],
    onHoverEnabled: boolean
): DictionaryTokenAnnotationConfig =>
    annotations.reduce<DictionaryTokenAnnotationConfig>(
        (updatedConfig, annotation) =>
            withTokenAnnotationHoverEnabled(updatedConfig, target, annotation, onHoverEnabled),
        config
    );

export const withTokenAnnotationSize = (
    config: DictionaryTokenAnnotationConfig,
    target: TokenAnnotationConfigTarget,
    annotation: TokenAnnotationSizeKey,
    size: number
): DictionaryTokenAnnotationConfig => ({
    ...config,
    [target]: {
        ...config[target],
        [annotation]: {
            ...config[target][annotation],
            size,
        },
    },
});

export const withTokenAnnotationSelection = (
    config: DictionaryTokenAnnotationConfig,
    annotation: TokenAnnotationTriggerKey,
    selection: TokenAnnotationSelection
): DictionaryTokenAnnotationConfig => {
    const statuses = new Set(selection.statuses);
    const states = new Set(selection.states);
    return {
        ...config,
        onStatuses: tokenAnnotationStatuses.map((status) => ({
            ...config.onStatuses[status],
            [annotation]: statuses.has(status),
        })),
        onStates: tokenAnnotationStates.map((state) => ({
            ...config.onStates[state],
            [annotation]: states.has(state),
        })),
    };
};

export function usePitchAccentStyleWarning(
    selectedDictionary: DictionaryTrack,
    supportsDictionaryTokenAnnotationConfig: boolean
) {
    const { t } = useTranslation();
    const dictionaryTokenUnderlineOverlineStyleLabelKey = useMemo(() => {
        switch (selectedDictionary.dictionaryTokenStyling) {
            case TokenStyling.UNDERLINE:
                return 'settings.dictionaryTokenStylingUnderline';
            case TokenStyling.OVERLINE:
                return 'settings.dictionaryTokenStylingOverline';
            default:
                return undefined;
        }
    }, [selectedDictionary.dictionaryTokenStyling]);
    const dictionaryTokenPitchAccentAnnotationEnabled = useMemo(
        () =>
            selectedDictionary.dictionaryTokenAnnotationConfig.onStatuses.some(({ pitchAccent }) => pitchAccent) ||
            selectedDictionary.dictionaryTokenAnnotationConfig.onStates.some(({ pitchAccent }) => pitchAccent),
        [
            selectedDictionary.dictionaryTokenAnnotationConfig.onStatuses,
            selectedDictionary.dictionaryTokenAnnotationConfig.onStates,
        ]
    );
    const dictionaryTokenPitchAccentHoverOnlyForAllTargets = useMemo(
        () =>
            tokenAnnotationTargets.every(
                ({ target }) => selectedDictionary.dictionaryTokenAnnotationConfig[target].pitchAccent.onHoverEnabled
            ),
        [selectedDictionary.dictionaryTokenAnnotationConfig]
    );
    const dictionaryTokenPitchAccentUnderlineOverlineStyleWarning =
        supportsDictionaryTokenAnnotationConfig &&
        dictionaryTokenUnderlineOverlineStyleLabelKey !== undefined &&
        dictionaryTokenPitchAccentAnnotationEnabled &&
        !dictionaryTokenPitchAccentHoverOnlyForAllTargets
            ? t('settings.dictionaryTokenPitchAccentAnnotationUnderlineOverlineStyle', {
                  style: t(dictionaryTokenUnderlineOverlineStyleLabelKey),
                  pitchAccentOnHover: t('settings.dictionaryTokenAnnotationHoverPitchAccent'),
              })
            : undefined;

    return dictionaryTokenPitchAccentUnderlineOverlineStyleWarning;
}
