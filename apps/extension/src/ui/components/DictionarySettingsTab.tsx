import React, { useCallback, useState, useRef } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import Stack from '@mui/material/Stack';
import Switch from '@mui/material/Switch';
import { AsbplayerSettings, NUM_DICTIONARY_TRACKS, compareDTField, Profile, DictionaryTrack } from '@/lib/settings';
import { Anki } from '@/lib/anki';
import SwitchLabelWithHoverEffect from './SwitchLabelWithHoverEffect';
import SettingsTextField from './SettingsTextField';
import SettingsSection from './SettingsSection';
import { DictionaryProvider } from '@/lib/dictionary-db';
import DictionaryImport from './DictionaryImport';
import WordBrowserDialog from './WordBrowserDialog';
import { AnkiSettings } from './dictionary-settings/AnkiSettings';
import { usePitchAccentStyleWarning } from './dictionary-settings/annotationConfig';
import { AnnotationStyling } from './dictionary-settings/AnnotationStyling';
import { AnnotationTriggers } from './dictionary-settings/AnnotationTriggers';
import { DictionaryAlert } from './dictionary-settings/DictionaryAlert';
import { DictionaryManagement } from './dictionary-settings/DictionaryManagement';
import { MatchSettings } from './dictionary-settings/MatchSettings';
import { WaniKaniSettings } from './dictionary-settings/WaniKaniSettings';
import { YomitanSettings, useYomitanConnection } from './dictionary-settings/YomitanSettings';

const ankiCacheDependentSettings = new Set<keyof DictionaryTrack>([
    'dictionaryYomitanUrl',
    'dictionaryYomitanParser',
    'dictionaryYomitanScanLength',
    'dictionaryAnkiDecks',
    'dictionaryAnkiWordFields',
    'dictionaryAnkiSentenceFields',
    'dictionaryAnkiMatureCutoff',
]);

const waniKaniCacheDependentSettings = new Set<keyof DictionaryTrack>([
    'dictionaryYomitanUrl',
    'dictionaryYomitanParser',
    'dictionaryYomitanScanLength',
    'dictionaryWaniKaniApiToken',
]);

interface Props {
    settings: AsbplayerSettings;
    dictionaryProvider: DictionaryProvider;
    extensionInstalled: boolean;
    supportsDictionaryBrowser: boolean;
    supportsDictionaryWaniKani: boolean;
    supportsDictionaryMatchAcrossScripts: boolean;
    supportsDictionaryTokenAnnotationConfig: boolean;
    supportsDictionaryTokenStatusDisplayAlpha: boolean;
    supportsDictionaryYomitanMecab: boolean;
    onSettingChanged: <K extends keyof AsbplayerSettings>(key: K, value: AsbplayerSettings[K]) => Promise<void>;
    onViewKeyboardShortcuts: () => void;
    profiles: Profile[];
    activeProfile?: string;
    anki: Anki;
}

const DictionarySettingsTab: React.FC<Props> = ({
    dictionaryProvider,
    settings,
    extensionInstalled,
    supportsDictionaryBrowser,
    supportsDictionaryWaniKani,
    supportsDictionaryMatchAcrossScripts,
    supportsDictionaryTokenAnnotationConfig,
    supportsDictionaryTokenStatusDisplayAlpha,
    supportsDictionaryYomitanMecab,
    onSettingChanged,
    onViewKeyboardShortcuts,
    profiles,
    activeProfile,
    anki,
}) => {
    const { t } = useTranslation();
    const { ankiConnectUrl, ankiConnectApiKey, dictionaryTracks } = settings;
    const initialDictionaryTracksRef = useRef(dictionaryTracks);
    const [selectedDictionaryTrack, setSelectedDictionaryTrack] = useState<number>(0);
    const selectedDictionary = dictionaryTracks[selectedDictionaryTrack];
    const updateTrack = (patch: Partial<DictionaryTrack>) => {
        const tracks = [...dictionaryTracks];
        tracks[selectedDictionaryTrack] = { ...selectedDictionary, ...patch };
        onSettingChanged('dictionaryTracks', tracks);
    };
    const getHelperTextForCacheSettingsDependencies = useCallback(
        (fieldName: string, key: keyof typeof selectedDictionary, error?: React.ReactNode) => {
            if (error) return error;
            const initialTrack = initialDictionaryTracksRef.current[selectedDictionaryTrack];
            if (compareDTField(key, initialTrack, selectedDictionary)) return;
            const helperTexts: string[] = [];
            if (ankiCacheDependentSettings.has(key)) {
                helperTexts.push(t('settings.ankiCacheDependentSettingsHelperText', { field: fieldName }));
            }
            if (waniKaniCacheDependentSettings.has(key)) {
                helperTexts.push(t('settings.waniKaniCacheDependentSettingsHelperText', { field: fieldName }));
            }
            return helperTexts.join(' ');
        },
        [selectedDictionary, selectedDictionaryTrack, t]
    );
    const [showDictionaryWaniKaniApiToken, setShowDictionaryWaniKaniApiToken] = useState(
        () => !selectedDictionary.dictionaryWaniKaniApiToken
    );

    const yomitanConnection = useYomitanConnection(selectedDictionary, supportsDictionaryYomitanMecab);
    const { dictionaryYomitanUrlError, dictionaryYomitanMecabError } = yomitanConnection;
    const dictionaryTokenPitchAccentUnderlineOverlineStyleWarning = usePitchAccentStyleWarning(
        selectedDictionary,
        supportsDictionaryTokenAnnotationConfig
    );

    const yomitanSectionRef = useRef<HTMLSpanElement | null>(null);
    const handleYomitanHelperTextClicked = () => {
        yomitanSectionRef.current?.scrollIntoView({ behavior: 'smooth' });
    };
    const [dictionaryImportOpen, setDictionaryImportOpen] = useState<boolean>(false);
    const [wordBrowserOpen, setWordBrowserOpen] = useState<boolean>(false);
    const ankiSectionRef = useRef<HTMLSpanElement | null>(null);
    const handleAnkiHelperTextClicked = () => ankiSectionRef.current?.scrollIntoView({ behavior: 'smooth' });

    return (
        <>
            <DictionaryImport
                open={dictionaryImportOpen}
                onClose={() => setDictionaryImportOpen(false)}
                dictionaryTracks={dictionaryTracks}
                selectedDictionaryTrack={selectedDictionaryTrack}
                dictionaryProvider={dictionaryProvider}
                activeProfile={activeProfile}
                profiles={profiles}
            />
            <WordBrowserDialog
                open={wordBrowserOpen}
                dictionaryProvider={dictionaryProvider}
                activeProfile={activeProfile}
                dictionaryTracks={dictionaryTracks}
                supportsDictionaryWaniKani={supportsDictionaryWaniKani}
                onClose={() => setWordBrowserOpen(false)}
            />
            <Stack spacing={1}>
                {(dictionaryYomitanUrlError || dictionaryYomitanMecabError || !extensionInstalled) && (
                    <DictionaryAlert severity="info">
                        <Stack spacing={1}>
                            {(dictionaryYomitanUrlError || dictionaryYomitanMecabError) && (
                                <div>
                                    <Trans
                                        i18nKey="settings.annotationHelperText"
                                        components={[
                                            <Link
                                                key={0}
                                                onClick={handleYomitanHelperTextClicked}
                                                sx={{ cursor: 'pointer' }}
                                            />,
                                        ]}
                                    />
                                </div>
                            )}
                            {!extensionInstalled && (
                                <div>
                                    <Trans i18nKey="settings.annotationNoExtensionWarn" />
                                </div>
                            )}
                        </Stack>
                    </DictionaryAlert>
                )}
                <DictionaryManagement
                    settings={settings}
                    dictionaryProvider={dictionaryProvider}
                    activeProfile={activeProfile}
                    supportsDictionaryBrowser={supportsDictionaryBrowser}
                    supportsDictionaryWaniKani={supportsDictionaryWaniKani}
                    onOpenWordBrowser={() => setWordBrowserOpen(true)}
                    onOpenDictionaryImport={() => setDictionaryImportOpen(true)}
                    onViewKeyboardShortcuts={onViewKeyboardShortcuts}
                    onViewAnkiSettings={handleAnkiHelperTextClicked}
                />
                <SettingsSection docs="docs/reference/settings#annotation">{t('settings.annotation')}</SettingsSection>
                <SettingsTextField
                    select
                    fullWidth
                    color="primary"
                    variant="outlined"
                    size="small"
                    label={t('settings.subtitleTrack')!}
                    value={selectedDictionaryTrack}
                    onChange={(e) => {
                        const track = Number(e.target.value);
                        setSelectedDictionaryTrack(track);
                        setShowDictionaryWaniKaniApiToken(!dictionaryTracks[track].dictionaryWaniKaniApiToken);
                    }}
                >
                    {[...Array(NUM_DICTIONARY_TRACKS).keys()].map((i) => (
                        <MenuItem key={i} value={i}>
                            {t('settings.subtitleTrackChoice', { trackNumber: i + 1 })}
                        </MenuItem>
                    ))}
                </SettingsTextField>
                <SwitchLabelWithHoverEffect
                    control={
                        <Switch
                            checked={selectedDictionary.dictionaryTokenAnnotationConfig.colorizeEnabled}
                            onChange={(e) => {
                                const colorizeEnabled = e.target.checked;
                                updateTrack({
                                    dictionaryColorizeSubtitles: colorizeEnabled,
                                    dictionaryTokenAnnotationConfig: {
                                        ...selectedDictionary.dictionaryTokenAnnotationConfig,
                                        colorizeEnabled,
                                    },
                                });
                            }}
                        />
                    }
                    label={t('settings.dictionaryColorizeSubtitles')}
                    labelPlacement="start"
                />
                <SwitchLabelWithHoverEffect
                    control={
                        <Switch
                            checked={selectedDictionary.dictionaryAutoGenerateStatistics}
                            onChange={(e) => {
                                updateTrack({ dictionaryAutoGenerateStatistics: e.target.checked });
                            }}
                        />
                    }
                    label={t('settings.dictionaryAutoGenerateStatistics')}
                    labelPlacement="start"
                />
                <AnnotationTriggers
                    selectedDictionary={selectedDictionary}
                    updateTrack={updateTrack}
                    supportsDictionaryTokenAnnotationConfig={supportsDictionaryTokenAnnotationConfig}
                    dictionaryTokenPitchAccentUnderlineOverlineStyleWarning={
                        dictionaryTokenPitchAccentUnderlineOverlineStyleWarning
                    }
                />
                <MatchSettings
                    selectedDictionary={selectedDictionary}
                    updateTrack={updateTrack}
                    supportsDictionaryMatchAcrossScripts={supportsDictionaryMatchAcrossScripts}
                />
                <YomitanSettings
                    selectedDictionary={selectedDictionary}
                    updateTrack={updateTrack}
                    connection={yomitanConnection}
                    supportsDictionaryYomitanMecab={supportsDictionaryYomitanMecab}
                    yomitanSectionRef={yomitanSectionRef}
                    getHelperTextForCacheSettingsDependencies={getHelperTextForCacheSettingsDependencies}
                />
                <AnkiSettings
                    selectedDictionary={selectedDictionary}
                    updateTrack={updateTrack}
                    anki={anki}
                    ankiConnectUrl={ankiConnectUrl}
                    ankiConnectApiKey={ankiConnectApiKey}
                    ankiSectionRef={ankiSectionRef}
                    getHelperTextForCacheSettingsDependencies={getHelperTextForCacheSettingsDependencies}
                />
                <WaniKaniSettings
                    selectedDictionary={selectedDictionary}
                    updateTrack={updateTrack}
                    selectedDictionaryTrack={selectedDictionaryTrack}
                    supportsDictionaryWaniKani={supportsDictionaryWaniKani}
                    showDictionaryWaniKaniApiToken={showDictionaryWaniKaniApiToken}
                    toggleApiTokenVisibility={() => setShowDictionaryWaniKaniApiToken((show) => !show)}
                    getHelperTextForCacheSettingsDependencies={getHelperTextForCacheSettingsDependencies}
                />
                <AnnotationStyling
                    selectedDictionary={selectedDictionary}
                    updateTrack={updateTrack}
                    settings={settings}
                    selectedDictionaryTrack={selectedDictionaryTrack}
                    supportsDictionaryTokenAnnotationConfig={supportsDictionaryTokenAnnotationConfig}
                    supportsDictionaryTokenStatusDisplayAlpha={supportsDictionaryTokenStatusDisplayAlpha}
                    dictionaryTokenPitchAccentUnderlineOverlineStyleWarning={
                        dictionaryTokenPitchAccentUnderlineOverlineStyleWarning
                    }
                />
            </Stack>
        </>
    );
};

export default DictionarySettingsTab;
