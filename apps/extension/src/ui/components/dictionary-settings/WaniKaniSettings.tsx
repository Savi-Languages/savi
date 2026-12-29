import { useCallback, useState, useEffect, useRef } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import RefreshIcon from '@mui/icons-material/Refresh';
import IconButton from '@mui/material/IconButton';
import Link from '@mui/material/Link';
import Tooltip from '@mui/material/Tooltip';
import Typography from '@mui/material/Typography';
import { WaniKani, WaniKaniUser } from '@/lib/wanikani';
import SettingsTokenField from '../SettingsTokenField';
import SettingsSection from '../SettingsSection';
import type { CacheSettingHelper, TrackEditorProps } from './types';

const waniKaniApiTokenSetupUrl = 'https://docs.asbplayer.dev/docs/guides/annotation#setup';

interface WaniKaniSettingsProps extends TrackEditorProps {
    selectedDictionaryTrack: number;
    supportsDictionaryWaniKani: boolean;
    showDictionaryWaniKaniApiToken: boolean;
    toggleApiTokenVisibility: () => void;
    getHelperTextForCacheSettingsDependencies: CacheSettingHelper;
}

export function WaniKaniSettings({
    selectedDictionary,
    updateTrack,
    selectedDictionaryTrack,
    supportsDictionaryWaniKani,
    showDictionaryWaniKaniApiToken,
    toggleApiTokenVisibility,
    getHelperTextForCacheSettingsDependencies,
}: WaniKaniSettingsProps) {
    const { t } = useTranslation();
    const [dictionaryWaniKaniError, setDictionaryWaniKaniError] = useState<string>();
    const [waniKaniUserInfo, setWaniKaniUserInfo] = useState<WaniKaniUser>();
    const [pendingDictionaryWaniKaniApiToken, setPendingDictionaryWaniKaniApiToken] = useState<string>();
    const dictionaryWaniKaniApiTokenSetupHelperText = (
        <Trans
            i18nKey="settings.dictionaryWaniKaniApiTokenHelperText"
            components={[<Link key={0} target="_blank" href={waniKaniApiTokenSetupUrl} />]}
        />
    );
    const dictionaryWaniKaniApiTokenCacheHelperText = getHelperTextForCacheSettingsDependencies(
        t('settings.dictionaryWaniKaniApiToken'),
        'dictionaryWaniKaniApiToken'
    );
    const dictionaryWaniKaniApiTokenHelperText =
        dictionaryWaniKaniError || !selectedDictionary.dictionaryWaniKaniApiToken.trim() ? (
            <>
                {dictionaryWaniKaniError ?? dictionaryWaniKaniApiTokenCacheHelperText}
                {(dictionaryWaniKaniError || dictionaryWaniKaniApiTokenCacheHelperText) && ' '}
                {dictionaryWaniKaniApiTokenSetupHelperText}
            </>
        ) : (
            dictionaryWaniKaniApiTokenCacheHelperText
        );
    const waniKaniUserInfoRequestId = useRef(0);
    const waniKaniUserInfoApiToken = useRef<string | undefined>(undefined);
    const waniKaniUserInfoRequest = useRef<{ apiToken: string; promise: Promise<WaniKaniUser> } | undefined>(undefined);
    const clearWaniKaniUserInfo = useCallback(() => {
        waniKaniUserInfoRequestId.current++;
        waniKaniUserInfoApiToken.current = undefined;
        waniKaniUserInfoRequest.current = undefined;
        setWaniKaniUserInfo(undefined);
    }, []);
    const requestDictionaryWaniKaniUserInfo = useCallback(
        async (apiToken: string) => {
            const trimmedApiToken = apiToken.trim();
            if (!trimmedApiToken) {
                setDictionaryWaniKaniError(undefined);
                clearWaniKaniUserInfo();
                return;
            }

            if (waniKaniUserInfo && waniKaniUserInfoApiToken.current === trimmedApiToken) return;

            const existingRequest = waniKaniUserInfoRequest.current;
            if (existingRequest?.apiToken === trimmedApiToken) {
                await existingRequest.promise.catch(() => undefined);
                return;
            }

            const requestId = ++waniKaniUserInfoRequestId.current;
            const promise = new WaniKani(trimmedApiToken).user();
            waniKaniUserInfoRequest.current = { apiToken: trimmedApiToken, promise };

            try {
                const user = await promise;
                if (requestId !== waniKaniUserInfoRequestId.current) return;
                setDictionaryWaniKaniError(undefined);
                waniKaniUserInfoApiToken.current = trimmedApiToken;
                setWaniKaniUserInfo(user);
            } catch (e) {
                if (requestId !== waniKaniUserInfoRequestId.current) return;
                waniKaniUserInfoApiToken.current = undefined;
                setWaniKaniUserInfo(undefined);
                if (e instanceof Error) {
                    setDictionaryWaniKaniError(e.message);
                } else if (typeof e === 'string') {
                    setDictionaryWaniKaniError(e);
                } else {
                    setDictionaryWaniKaniError(String(e));
                }
            } finally {
                if (waniKaniUserInfoRequest.current?.promise === promise) {
                    waniKaniUserInfoRequest.current = undefined;
                }
            }
        },
        [clearWaniKaniUserInfo, waniKaniUserInfo]
    );

    useEffect(() => {
        setDictionaryWaniKaniError(undefined);
        setPendingDictionaryWaniKaniApiToken(undefined);
        clearWaniKaniUserInfo();
    }, [clearWaniKaniUserInfo, selectedDictionaryTrack]);

    useEffect(() => {
        if (pendingDictionaryWaniKaniApiToken === undefined) return;

        const timeout = setTimeout(() => {
            void requestDictionaryWaniKaniUserInfo(pendingDictionaryWaniKaniApiToken);
        }, 3000);

        return () => clearTimeout(timeout);
    }, [pendingDictionaryWaniKaniApiToken, requestDictionaryWaniKaniUserInfo]);

    return (
        <>
            {supportsDictionaryWaniKani && (
                <>
                    <SettingsSection>{t('settings.dictionaryWaniKaniSection')}</SettingsSection>
                    {waniKaniUserInfo && (
                        <Typography variant="body2" color="textSecondary">
                            {`${waniKaniUserInfo.data.username}: ${waniKaniUserInfo.data.level}/${
                                waniKaniUserInfo.data.subscription.max_level_granted ?? '?'
                            }`}
                        </Typography>
                    )}
                    <SettingsTokenField
                        label={t('settings.dictionaryWaniKaniApiToken')}
                        value={selectedDictionary.dictionaryWaniKaniApiToken}
                        revealed={showDictionaryWaniKaniApiToken}
                        toggle={toggleApiTokenVisibility}
                        error={Boolean(dictionaryWaniKaniError)}
                        helperText={dictionaryWaniKaniApiTokenHelperText}
                        onChange={(apiToken) => {
                            clearWaniKaniUserInfo();
                            setPendingDictionaryWaniKaniApiToken(apiToken);
                            updateTrack({ dictionaryWaniKaniApiToken: apiToken });
                        }}
                    >
                        <Tooltip title="">
                            <span>
                                <IconButton
                                    disabled={!selectedDictionary.dictionaryWaniKaniApiToken.trim()}
                                    onClick={() =>
                                        void requestDictionaryWaniKaniUserInfo(
                                            selectedDictionary.dictionaryWaniKaniApiToken
                                        )
                                    }
                                >
                                    <RefreshIcon />
                                </IconButton>
                            </span>
                        </Tooltip>
                    </SettingsTokenField>
                </>
            )}
        </>
    );
}
