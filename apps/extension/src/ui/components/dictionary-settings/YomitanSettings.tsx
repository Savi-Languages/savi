import SettingsConnectionRefresh from '../SettingsConnectionRefresh';
import React, { useCallback, useState, useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import Link from '@mui/material/Link';
import MenuItem from '@mui/material/MenuItem';
import { DictionaryTrack } from '@/lib/settings';
import { Yomitan } from '@/lib/yomitan/yomitan';
import SettingsTextField from '../SettingsTextField';
import SettingsSection from '../SettingsSection';
import { DictionaryAlert } from './DictionaryAlert';
import type { CacheSettingHelper, TrackEditorProps } from './types';

const yomitanInstallerUrl = 'https://github.com/yomidevs/yomitan-api';
const yomitanMecabInstallerUrl = 'https://github.com/yomidevs/yomitan-mecab-installer';

export function useYomitanConnection(selectedDictionary: DictionaryTrack, supportsDictionaryYomitanMecab: boolean) {
    const [dictionaryYomitanUrlError, setDictionaryYomitanUrlError] = useState<string>();
    const [dictionaryYomitanMecabError, setDictionaryYomitanMecabError] = useState<React.ReactNode>();
    const dictionaryRequestYomitan = useCallback(async () => {
        try {
            const yomitan = new Yomitan(selectedDictionary);
            await yomitan.version();
            setDictionaryYomitanUrlError(undefined);
            if (!supportsDictionaryYomitanMecab) {
                setDictionaryYomitanMecabError(undefined);
                return;
            }
            if (selectedDictionary.dictionaryYomitanParser !== 'mecab' || yomitan.getSupportsMecabLemma()) {
                setDictionaryYomitanMecabError(undefined);
                return;
            }
            if (yomitan.getSupportsMecab()) {
                setDictionaryYomitanMecabError(
                    <Trans
                        i18nKey="settings.dictionaryYomitanMecabLemmaNotSupportedError"
                        components={[<Link key={0} target="_blank" href={yomitanMecabInstallerUrl} />]}
                    />
                );
                return;
            }
            setDictionaryYomitanMecabError(
                <Trans
                    i18nKey="settings.dictionaryYomitanMecabNotSupportedError"
                    components={[<Link key={0} target="_blank" href={yomitanMecabInstallerUrl} />]}
                />
            );
        } catch (e) {
            console.error(e);
            if (e instanceof Error) {
                setDictionaryYomitanUrlError(e.message);
            } else if (typeof e === 'string') {
                setDictionaryYomitanUrlError(e);
            } else {
                setDictionaryYomitanUrlError(String(e));
            }
        }
    }, [selectedDictionary, supportsDictionaryYomitanMecab]);

    useEffect(() => {
        let canceled = false;

        const timeout = setTimeout(async () => {
            if (canceled) {
                return;
            }

            dictionaryRequestYomitan();
        }, 3000);

        return () => {
            canceled = true;
            clearTimeout(timeout);
        };
    }, [dictionaryRequestYomitan]);

    return { dictionaryYomitanUrlError, dictionaryYomitanMecabError, dictionaryRequestYomitan };
}

interface YomitanSettingsProps extends TrackEditorProps {
    connection: ReturnType<typeof useYomitanConnection>;
    supportsDictionaryYomitanMecab: boolean;
    yomitanSectionRef: React.Ref<HTMLSpanElement>;
    getHelperTextForCacheSettingsDependencies: CacheSettingHelper;
}

export function YomitanSettings({
    selectedDictionary,
    updateTrack,
    connection,
    supportsDictionaryYomitanMecab,
    yomitanSectionRef,
    getHelperTextForCacheSettingsDependencies,
}: YomitanSettingsProps) {
    const { t } = useTranslation();
    const { dictionaryYomitanUrlError, dictionaryYomitanMecabError, dictionaryRequestYomitan } = connection;

    return (
        <>
            <SettingsSection ref={yomitanSectionRef}>{t('settings.dictionaryYomitanSection')}</SettingsSection>
            {dictionaryYomitanUrlError && (
                <DictionaryAlert severity="info">
                    <Trans
                        i18nKey={t('settings.yomitanHelperText')}
                        components={[<Link key={0} target="_blank" href={yomitanInstallerUrl} />]}
                    />
                </DictionaryAlert>
            )}
            <SettingsTextField
                label={t('settings.dictionaryYomitanUrl')}
                value={selectedDictionary.dictionaryYomitanUrl}
                error={Boolean(dictionaryYomitanUrlError)}
                helperText={getHelperTextForCacheSettingsDependencies(
                    t('settings.dictionaryYomitanUrl'),
                    'dictionaryYomitanUrl',
                    dictionaryYomitanUrlError
                )}
                color="primary"
                onChange={(e) => {
                    updateTrack({ dictionaryYomitanUrl: e.target.value });
                }}
                slotProps={{
                    input: {
                        endAdornment: <SettingsConnectionRefresh onRefresh={dictionaryRequestYomitan} />,
                    },
                }}
            />
            {dictionaryYomitanMecabError && (
                <DictionaryAlert severity="info">{dictionaryYomitanMecabError}</DictionaryAlert>
            )}
            {supportsDictionaryYomitanMecab && (
                <SettingsTextField
                    select
                    label={t('settings.dictionaryYomitanParser')}
                    value={selectedDictionary.dictionaryYomitanParser}
                    error={Boolean(dictionaryYomitanMecabError)}
                    helperText={getHelperTextForCacheSettingsDependencies(
                        t('settings.dictionaryYomitanParser'),
                        'dictionaryYomitanParser',
                        dictionaryYomitanMecabError
                    )}
                    color="primary"
                    onChange={(e) => {
                        updateTrack({
                            dictionaryYomitanParser: e.target.value as DictionaryTrack['dictionaryYomitanParser'],
                        });
                    }}
                >
                    <MenuItem value="scanning-parser">{t('settings.dictionaryYomitanScanningParser')}</MenuItem>
                    <MenuItem value="mecab">{t('settings.dictionaryYomitanMecabParser')}</MenuItem>
                </SettingsTextField>
            )}
            {(selectedDictionary.dictionaryYomitanParser === 'scanning-parser' || !supportsDictionaryYomitanMecab) && (
                <SettingsTextField
                    type="number"
                    label={t('settings.dictionaryYomitanScanLength')}
                    value={selectedDictionary.dictionaryYomitanScanLength}
                    helperText={getHelperTextForCacheSettingsDependencies(
                        t('settings.dictionaryYomitanScanLength'),
                        'dictionaryYomitanScanLength'
                    )}
                    color="primary"
                    onChange={(e) => {
                        updateTrack({ dictionaryYomitanScanLength: Number(e.target.value) });
                    }}
                    slotProps={{
                        htmlInput: { min: 1, max: 128, step: 1 },
                    }}
                />
            )}
        </>
    );
}
