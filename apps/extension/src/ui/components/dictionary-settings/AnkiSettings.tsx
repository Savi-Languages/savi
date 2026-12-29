import React, { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import SettingsRadioGroup from '../SettingsRadioGroup';
import Autocomplete from '@mui/material/Autocomplete';
import Checkbox from '@mui/material/Checkbox';
import ListItemIcon from '@mui/material/ListItemIcon';
import ListItemText from '@mui/material/ListItemText';
import { NUM_TOKEN_STATUSES, TokenStatus, DictionaryTrack } from '@/lib/settings';
import { Anki } from '@/lib/anki';
import SettingsTextField from '../SettingsTextField';
import SettingsSection from '../SettingsSection';
import type { CacheSettingHelper, TrackEditorProps } from './types';

interface AnkiSettingsProps extends TrackEditorProps {
    anki: Anki;
    ankiConnectUrl: string;
    ankiConnectApiKey: string;
    ankiSectionRef: React.Ref<HTMLSpanElement>;
    getHelperTextForCacheSettingsDependencies: CacheSettingHelper;
}

export function AnkiSettings({
    selectedDictionary,
    updateTrack,
    anki,
    ankiConnectUrl,
    ankiConnectApiKey,
    ankiSectionRef,
    getHelperTextForCacheSettingsDependencies,
}: AnkiSettingsProps) {
    const { t } = useTranslation();
    const [deckNames, setDeckNames] = useState<string[]>();
    const [allFieldNames, setAllFieldNames] = useState<string[]>();
    const [ankiError, setAnkiError] = useState<string>();

    useEffect(() => {
        void (async () => {
            try {
                setDeckNames((await anki.deckNames(ankiConnectUrl)).sort((a, b) => a.localeCompare(b)));
                const modelNames = await anki.modelNames(ankiConnectUrl);
                const allFieldNamesSet = new Set<string>();
                for (const modelName of modelNames) {
                    const fieldNames = await anki.modelFieldNames(modelName, ankiConnectUrl);
                    for (const fieldName of fieldNames) {
                        allFieldNamesSet.add(fieldName);
                    }
                }
                setAllFieldNames(Array.from(allFieldNamesSet).sort((a, b) => a.localeCompare(b)));
            } catch (e) {
                setDeckNames(undefined);
                setAllFieldNames(undefined);
                setAnkiError(e instanceof Error ? e.message : String(e));
            }
        })();
    }, [anki, ankiConnectUrl, ankiConnectApiKey]);

    return (
        <>
            <SettingsSection ref={ankiSectionRef}>{t('settings.anki')}</SettingsSection>
            {(
                [
                    {
                        field: 'dictionaryAnkiDecks',
                        choices: deckNames,
                        label: t('settings.dictionaryAnkiDecks'),
                        placeholder: t('settings.dictionaryAnkiSelectDecks'),
                    },
                    {
                        field: 'dictionaryAnkiWordFields',
                        choices: allFieldNames,
                        label: t('settings.dictionaryAnkiWordFields'),
                        placeholder: t('settings.dictionaryAnkiSelectFields'),
                    },
                    {
                        field: 'dictionaryAnkiSentenceFields',
                        choices: allFieldNames,
                        label: t('settings.dictionaryAnkiSentenceFields'),
                        placeholder: t('settings.dictionaryAnkiSelectFields'),
                    },
                ] as const
            ).map(({ field, choices, label, placeholder }) => (
                <Autocomplete<string, true>
                    key={field}
                    multiple
                    options={choices ?? []}
                    value={selectedDictionary[field]}
                    onChange={(_, items) => updateTrack({ [field]: items })}
                    disableCloseOnSelect
                    renderOption={({ key, ...props }, option, { selected }) => (
                        <li key={key} {...props}>
                            <ListItemIcon>
                                <Checkbox edge="start" checked={selected} tabIndex={-1} disableRipple />
                            </ListItemIcon>
                            <ListItemText primary={option} />
                        </li>
                    )}
                    renderInput={(params) => (
                        <SettingsTextField
                            {...params}
                            label={label}
                            placeholder={placeholder}
                            error={Boolean(ankiError)}
                            helperText={getHelperTextForCacheSettingsDependencies(label, field, ankiError)}
                            fullWidth
                        />
                    )}
                />
            ))}
            <SettingsTextField
                type="number"
                label={t('settings.dictionaryAnkiMatureCutoff')}
                value={selectedDictionary.dictionaryAnkiMatureCutoff}
                helperText={getHelperTextForCacheSettingsDependencies(
                    t('settings.dictionaryAnkiMatureCutoff'),
                    'dictionaryAnkiMatureCutoff'
                )}
                color="primary"
                onChange={(e) => {
                    updateTrack({ dictionaryAnkiMatureCutoff: Number(e.target.value) });
                }}
                slotProps={{
                    htmlInput: { min: 1, max: 36500, step: 1 },
                }}
            />
            <SettingsRadioGroup<DictionaryTrack['dictionaryAnkiTreatSuspended']>
                labelComponent="legend"
                label={t('settings.dictionaryAnkiTreatSuspended')}
                value={selectedDictionary.dictionaryAnkiTreatSuspended}
                options={[
                    { value: 'NORMAL', label: t('settings.dictionaryAnkiTreatSuspendedNormal') },
                    ...Array.from({ length: NUM_TOKEN_STATUSES }, (_, i): TokenStatus => NUM_TOKEN_STATUSES - 1 - i)
                        .filter((status) => status !== TokenStatus.UNCOLLECTED)
                        .map((value) => ({ value, label: t(`settings.dictionaryTokenStatus${value}`) })),
                ]}
                onChange={(dictionaryAnkiTreatSuspended) => updateTrack({ dictionaryAnkiTreatSuspended })}
            />
        </>
    );
}
