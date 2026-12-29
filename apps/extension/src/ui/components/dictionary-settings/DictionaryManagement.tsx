import type { ReactNode } from 'react';
import { useCallback, useState, useEffect } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import RefreshIcon from '@mui/icons-material/Refresh';
import Button from '@mui/material/Button';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { AsbplayerSettings, dictionaryStatusCollectionEnabled } from '@/lib/settings';
import SettingsSection from '../SettingsSection';
import {
    DictionaryBuildAnkiCacheStateError,
    DictionaryBuildAnkiCacheStateErrorCode,
    DictionaryBuildAnkiCacheStateType,
    DictionaryBuildWaniKaniCacheStateError,
    DictionaryBuildWaniKaniCacheStateErrorCode,
    DictionaryBuildWaniKaniCacheStateType,
} from '@/lib/message';
import { DictionaryProvider } from '@/lib/dictionary-db';
import { ensureStoragePersisted } from '@/lib/util';
import { useBuildAnkiCacheState, useBuildWaniKaniCacheState } from './cacheStatus';
import { DictionaryAlert } from './DictionaryAlert';

function DatabaseHeading({ children }: { children: ReactNode }) {
    return (
        <Typography variant="h6" sx={{ fontWeight: 'bold', pb: 0.5, pt: 1 }}>
            {children}
        </Typography>
    );
}

function DatabaseHelpText({ children }: { children: ReactNode }) {
    return (
        <Typography variant="caption" color="textSecondary">
            {children}
        </Typography>
    );
}

function settingsHelpLink(onClick: () => void) {
    return <Link key={0} onClick={onClick} sx={{ cursor: 'pointer' }} />;
}

interface CacheBuildSectionProps {
    title: string;
    buildLabel: string;
    onBuild: () => void;
    loading: boolean;
    disabled: boolean;
    helpText: ReactNode;
    children: ReactNode;
}

function CacheBuildSection({
    title,
    buildLabel,
    onBuild,
    loading,
    disabled,
    helpText,
    children,
}: CacheBuildSectionProps) {
    return (
        <Stack spacing={1}>
            <DatabaseHeading>{title}</DatabaseHeading>
            <Button
                variant="contained"
                color="primary"
                style={{ width: '100%' }}
                onClick={onBuild}
                loading={loading}
                disabled={disabled}
                startIcon={<RefreshIcon />}
            >
                {buildLabel}
            </Button>
            <DatabaseHelpText>{helpText}</DatabaseHelpText>
            {children}
        </Stack>
    );
}

interface DictionaryManagementProps {
    settings: AsbplayerSettings;
    dictionaryProvider: DictionaryProvider;
    activeProfile?: string;
    supportsDictionaryBrowser: boolean;
    supportsDictionaryWaniKani: boolean;
    onOpenWordBrowser: () => void;
    onOpenDictionaryImport: () => void;
    onViewKeyboardShortcuts: () => void;
    onViewAnkiSettings: () => void;
}

export function DictionaryManagement({
    settings,
    dictionaryProvider,
    activeProfile,
    supportsDictionaryBrowser,
    supportsDictionaryWaniKani,
    onOpenWordBrowser,
    onOpenDictionaryImport,
    onViewKeyboardShortcuts,
    onViewAnkiSettings,
}: DictionaryManagementProps) {
    const { t } = useTranslation();
    const { dictionaryTracks } = settings;
    const [exportingDictionaryDB, setExportingDictionaryDB] = useState<boolean>();
    const handleExportDictionaryDB = useCallback(async () => {
        void ensureStoragePersisted();
        try {
            setExportingDictionaryDB(true);
            await dictionaryProvider.exportRecordLocalBulk();
        } finally {
            setExportingDictionaryDB(false);
        }
    }, [dictionaryProvider]);

    const buildAnkiCacheDisabled = dictionaryTracks.every(
        (dt) => !dictionaryStatusCollectionEnabled(dt, { includeStates: false })
    );
    const ankiFieldsEnabled = dictionaryTracks.some(
        (dt) => dt.dictionaryAnkiWordFields.length || dt.dictionaryAnkiSentenceFields.length
    );
    const buildWaniKaniCacheDisabled = dictionaryTracks.every(
        (dt) => !dictionaryStatusCollectionEnabled(dt, { includeStates: false })
    );
    const waniKaniTokenEnabled = dictionaryTracks.some((dt) => dt.dictionaryWaniKaniApiToken.trim());
    const [buildingAnkiCache, setBuildingAnkiCache] = useState<boolean>(false);
    const { severity: buildMessageSeverity, msg: buildMessage, setBuildAnkiCacheState } = useBuildAnkiCacheState();
    const [buildingWaniKaniCache, setBuildingWaniKaniCache] = useState<boolean>(false);
    const {
        severity: buildWaniKaniMessageSeverity,
        msg: buildWaniKaniMessage,
        setBuildWaniKaniCacheState,
    } = useBuildWaniKaniCacheState();

    const handleBuildAnkiCache = useCallback(async () => {
        try {
            setBuildingAnkiCache(true);
            setBuildAnkiCacheState(undefined);
            void ensureStoragePersisted();
            await dictionaryProvider.buildAnkiCache(activeProfile, settings);
        } catch (e) {
            console.error('Failed to send build Anki cache message', e);
            setBuildAnkiCacheState({
                type: DictionaryBuildAnkiCacheStateType.error,
                body: {
                    code: DictionaryBuildAnkiCacheStateErrorCode.failedToBuild,
                    msg: e instanceof Error ? e.message : String(e),
                } as DictionaryBuildAnkiCacheStateError,
            });
        } finally {
            setBuildingAnkiCache(false);
        }
    }, [dictionaryProvider, settings, activeProfile, setBuildAnkiCacheState]);

    useEffect(() => {
        return dictionaryProvider.onBuildAnkiCacheStateChange(setBuildAnkiCacheState);
    }, [dictionaryProvider, setBuildAnkiCacheState]);

    const handleBuildWaniKaniCache = useCallback(async () => {
        try {
            setBuildingWaniKaniCache(true);
            setBuildWaniKaniCacheState(undefined);
            void ensureStoragePersisted();
            await dictionaryProvider.buildWaniKaniCache(activeProfile);
        } catch (e) {
            console.error('Failed to send build WaniKani cache message', e);
            dictionaryTracks.forEach((dt, track) => {
                if (!dictionaryStatusCollectionEnabled(dt, { includeStates: false })) return;
                setBuildWaniKaniCacheState({
                    type: DictionaryBuildWaniKaniCacheStateType.error,
                    body: {
                        track,
                        code: DictionaryBuildWaniKaniCacheStateErrorCode.failedToBuild,
                        msg: e instanceof Error ? e.message : String(e),
                    } as DictionaryBuildWaniKaniCacheStateError,
                });
            });
        } finally {
            setBuildingWaniKaniCache(false);
        }
    }, [dictionaryProvider, dictionaryTracks, activeProfile, setBuildWaniKaniCacheState]);

    useEffect(() => {
        return dictionaryProvider.onBuildWaniKaniCacheStateChange(setBuildWaniKaniCacheState);
    }, [dictionaryProvider, setBuildWaniKaniCacheState]);

    return (
        <>
            <SettingsSection>{t('settings.manageWords')}</SettingsSection>
            <Stack spacing={1}>
                {supportsDictionaryBrowser && (
                    <Button variant="contained" color="primary" onClick={onOpenWordBrowser}>
                        {t('settings.dictionaryBrowser.title')}
                    </Button>
                )}
                <div>
                    <DatabaseHeading>{t('settings.dictionaryLocalWordDatabase')}</DatabaseHeading>
                    <Stack direction="row" spacing={1} alignItems="center">
                        <Button
                            variant="contained"
                            color="primary"
                            style={{ flex: 1 }}
                            onClick={onOpenDictionaryImport}
                        >
                            {t('action.importDictionaryLocalRecords')}
                        </Button>
                        <Button
                            variant="contained"
                            color="primary"
                            style={{ flex: 1 }}
                            onClick={handleExportDictionaryDB}
                            loading={exportingDictionaryDB}
                        >
                            {t('action.exportDictionaryLocalRecords')}
                        </Button>
                    </Stack>
                    <DatabaseHelpText>
                        <Trans
                            i18nKey={'settings.annotationLocalAnkiHelperText'}
                            components={[settingsHelpLink(onViewKeyboardShortcuts)]}
                        />
                    </DatabaseHelpText>
                </div>
                <CacheBuildSection
                    title={t('settings.dictionaryAnkiWordDatabase')}
                    buildLabel={t('settings.buildAnkiCache')}
                    onBuild={handleBuildAnkiCache}
                    loading={buildingAnkiCache}
                    disabled={buildAnkiCacheDisabled}
                    helpText={
                        <>
                            {t('settings.buildAnkiCacheHelperText')}{' '}
                            {!ankiFieldsEnabled && (
                                <Trans
                                    i18nKey={'settings.buildAnkiCacheAnkiEnableHelperText'}
                                    components={[settingsHelpLink(onViewAnkiSettings)]}
                                />
                            )}
                        </>
                    }
                >
                    {buildMessage && buildMessageSeverity && (
                        <div style={{ marginTop: 8 }}>
                            <DictionaryAlert severity={buildMessageSeverity}>{buildMessage}</DictionaryAlert>
                        </div>
                    )}
                </CacheBuildSection>
                {supportsDictionaryWaniKani && (
                    <CacheBuildSection
                        title={t('settings.dictionaryWaniKaniWordDatabase')}
                        buildLabel={t('settings.buildWaniKaniCache')}
                        onBuild={() => void handleBuildWaniKaniCache()}
                        loading={buildingWaniKaniCache}
                        disabled={buildWaniKaniCacheDisabled}
                        helpText={
                            <>
                                {t('settings.buildWaniKaniCacheHelperText')}{' '}
                                {!waniKaniTokenEnabled && t('settings.buildWaniKaniCacheTokenEnableHelperText')}
                            </>
                        }
                    >
                        {buildWaniKaniMessage && buildWaniKaniMessageSeverity && (
                            <div style={{ marginTop: 8 }}>
                                <DictionaryAlert
                                    severity={buildWaniKaniMessageSeverity}
                                    sx={{ whiteSpace: 'pre-line' }}
                                >
                                    {buildWaniKaniMessage}
                                </DictionaryAlert>
                            </div>
                        )}
                    </CacheBuildSection>
                )}
            </Stack>
        </>
    );
}
