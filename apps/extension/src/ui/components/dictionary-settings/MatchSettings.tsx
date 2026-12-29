import { useTranslation } from 'react-i18next';
import SettingsRadioGroup from '../SettingsRadioGroup';
import Switch from '@mui/material/Switch';
import { TokenMatchStrategy, TokenMatchStrategyPriority, DictionaryTrack } from '@/lib/settings';
import SwitchLabelWithHoverEffect from '../SwitchLabelWithHoverEffect';
import SettingsSection from '../SettingsSection';
import type { TrackEditorProps } from './types';

interface MatchSettingsProps extends TrackEditorProps {
    supportsDictionaryMatchAcrossScripts: boolean;
}

export function MatchSettings({
    selectedDictionary,
    updateTrack,
    supportsDictionaryMatchAcrossScripts,
}: MatchSettingsProps) {
    const { t } = useTranslation();
    const matchStrategies = [
        {
            value: TokenMatchStrategy.ANY_FORM_COLLECTED,
            label: t('settings.dictionaryTokenMatchStrategyAnyFormCollected'),
        },
        {
            value: TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED,
            label: t('settings.dictionaryTokenMatchStrategyLemmaOrExactFormCollected'),
        },
        {
            value: TokenMatchStrategy.LEMMA_FORM_COLLECTED,
            label: t('settings.dictionaryTokenMatchStrategyLemmaFormCollected'),
        },
        {
            value: TokenMatchStrategy.EXACT_FORM_COLLECTED,
            label: t('settings.dictionaryTokenMatchStrategyExactFormCollected'),
        },
    ];

    const showTokenMatchStrategyPriority = [
        selectedDictionary.dictionaryTokenMatchStrategy,
        selectedDictionary.dictionaryAnkiSentenceTokenMatchStrategy,
    ].some(
        (s) => s === TokenMatchStrategy.ANY_FORM_COLLECTED || s === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED
    );
    const showMatchAcrossScriptsForStrategy = (strategy: TokenMatchStrategy) =>
        supportsDictionaryMatchAcrossScripts &&
        (strategy === TokenMatchStrategy.ANY_FORM_COLLECTED ||
            strategy === TokenMatchStrategy.LEMMA_FORM_COLLECTED ||
            strategy === TokenMatchStrategy.LEMMA_OR_EXACT_FORM_COLLECTED);
    const showWordMatchAcrossScripts = showMatchAcrossScriptsForStrategy(
        selectedDictionary.dictionaryTokenMatchStrategy
    );
    const showSentenceMatchAcrossScripts = showMatchAcrossScriptsForStrategy(
        selectedDictionary.dictionaryAnkiSentenceTokenMatchStrategy
    );
    const renderDictionaryMatchAcrossScripts = () => (
        <SwitchLabelWithHoverEffect
            control={
                <Switch
                    checked={selectedDictionary.dictionaryMatchAcrossScripts}
                    onChange={(e) => {
                        updateTrack({ dictionaryMatchAcrossScripts: e.target.checked });
                    }}
                />
            }
            label={t('settings.dictionaryMatchAcrossScripts')}
            labelPlacement="start"
        />
    );

    return (
        <>
            <SettingsSection>{t('settings.coloringStrategy')}</SettingsSection>
            <SettingsRadioGroup<DictionaryTrack['dictionaryTokenMatchStrategy']>
                labelComponent="legend"
                label={t('settings.dictionaryTokenMatchStrategy')}
                value={selectedDictionary.dictionaryTokenMatchStrategy}
                options={matchStrategies}
                onChange={(dictionaryTokenMatchStrategy) => updateTrack({ dictionaryTokenMatchStrategy })}
            />
            {showWordMatchAcrossScripts && renderDictionaryMatchAcrossScripts()}
            {showTokenMatchStrategyPriority && (
                <SettingsRadioGroup<DictionaryTrack['dictionaryTokenMatchStrategyPriority']>
                    labelComponent="legend"
                    label={t('settings.dictionaryTokenMatchStrategyPriority')}
                    value={selectedDictionary.dictionaryTokenMatchStrategyPriority}
                    options={[
                        {
                            value: TokenMatchStrategyPriority.EXACT,
                            label: t('settings.dictionaryTokenMatchStrategyPriorityExact'),
                        },
                        {
                            value: TokenMatchStrategyPriority.LEMMA,
                            label: t('settings.dictionaryTokenMatchStrategyPriorityLemma'),
                        },
                        {
                            value: TokenMatchStrategyPriority.BEST_KNOWN,
                            label: t('settings.dictionaryTokenMatchStrategyPriorityBestKnown'),
                        },
                        {
                            value: TokenMatchStrategyPriority.LEAST_KNOWN,
                            label: t('settings.dictionaryTokenMatchStrategyPriorityLeastKnown'),
                        },
                    ]}
                    onChange={(dictionaryTokenMatchStrategyPriority) =>
                        updateTrack({ dictionaryTokenMatchStrategyPriority })
                    }
                />
            )}
            <SettingsRadioGroup<DictionaryTrack['dictionaryAnkiSentenceTokenMatchStrategy']>
                labelComponent="legend"
                label={t('settings.dictionaryAnkiSentenceTokenMatchStrategy')}
                value={selectedDictionary.dictionaryAnkiSentenceTokenMatchStrategy}
                options={matchStrategies}
                onChange={(dictionaryAnkiSentenceTokenMatchStrategy) =>
                    updateTrack({ dictionaryAnkiSentenceTokenMatchStrategy })
                }
            />
            {showSentenceMatchAcrossScripts && renderDictionaryMatchAcrossScripts()}
        </>
    );
}
