import PersonalStats from '@/savi/watch-review/PersonalStats';
import SavedClips from '@/savi/capture/SavedClips';
import PlayerHelp from '@/player/components/PlayerHelp';
import UpdateNotice from './UpdateNotice';
import type { Problem } from '@/player/services/player-recovery';
import { dismissProblems, recentProblems } from '@/savi/player-problems';
import { useCallback, useState } from 'react';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Button from '@mui/material/Button';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Switch from '@mui/material/Switch';
import FormControlLabel from '@mui/material/FormControlLabel';
import SettingsOutlined from '@mui/icons-material/SettingsOutlined';
import ArrowForward from '@mui/icons-material/ArrowForward';
import Launch from '@mui/icons-material/Launch';
import Translate from '@mui/icons-material/Translate';
import { isMobile } from 'react-device-detect';
import { AsbplayerSettings, Profile } from '@/lib/settings';
import { DictionaryProvider } from '@/lib/dictionary-db';
import SaviBrand from '@/ui/components/SaviBrand';
import Tooltip from '@/ui/components/Tooltip';
import { useI18n } from '../hooks/use-i18n';
import { useTranslation } from 'react-i18next';
import { useSaviAccount } from '../hooks/use-savi-account';
import SaviCapturePanel, { queryCaptureState } from '@/savi/capture/SaviCapturePanel';

interface Props {
    dictionaryProvider: DictionaryProvider;
    settings: AsbplayerSettings;
    commands: any;
    onSettingsChanged: (settings: Partial<AsbplayerSettings>) => void;
    onOpenApp: () => void;
    onOpenSidePanel: () => void;
    onOpenExtensionShortcuts: () => void;
    onOpenUserGuide: () => void;
    profiles: Profile[];
    activeProfile?: string;
    onNewProfile: (name: string) => void;
    onRemoveProfile: (name: string) => void;
    onSetActiveProfile: (name: string | undefined) => void;
}

export default function Popup({ settings, onSettingsChanged, onOpenApp, onOpenSidePanel, onOpenUserGuide }: Props) {
    const { initialized } = useI18n({ language: settings.language });
    const { t } = useTranslation();
    const account = useSaviAccount(settings.saviCloudUrl ?? '');
    const [problems, setProblems] = useState<Problem[]>();
    const [showNotes, setShowNotes] = useState(false);
    const [error, setError] = useState<string>();
    const openSettings = useCallback(async (section = 'savi-settings') => {
        await browser.tabs.create({ active: true, url: `${browser.runtime.getURL('/options.html')}#${section}` });
    }, []);
    const recover = async (code: Problem) => {
        switch (code) {
            case 'capture':
                return (await queryCaptureState()).active ? 'Recording is active.' : 'No recording is active.';
            case 'subtitles': {
                const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
                if (tab?.id === undefined) throw Error('No active tab');
                await browser.tabs.sendMessage(tab.id, {
                    sender: 'asbplayer-extension-to-video',
                    message: { command: 'toggle-video-select' },
                });
                return 'Check the active video for the track picker. If it did not open, reload the video tab and retry.';
            }
            case 'dictionary':
                return openSettings('annotation');
            case 'connection':
                return openSettings();
            case 'save':
                setProblems(undefined);
                setShowNotes(true);
        }
    };
    if (!initialized) return null;
    return (
        <Box component="main" sx={{ p: 2.5, bgcolor: 'background.paper' }}>
            <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ mb: 3 }}>
                <SaviBrand caption={t('saviUi.watchingCompanion')} />
                <Tooltip title={t('settings.title')}>
                    <IconButton aria-label={t('settings.title')} onClick={() => openSettings()}>
                        <SettingsOutlined />
                    </IconButton>
                </Tooltip>
            </Stack>
            <UpdateNotice />
            <Typography variant="overline" color="primary" sx={{ fontSize: 10, letterSpacing: '0.14em' }}>
                {t('saviUi.makeItYours')}
            </Typography>
            <Typography component="h1" variant="h4" sx={{ fontSize: 29, mt: 0.5 }}>
                {t('saviUi.keepWatching')}
            </Typography>
            <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 2.5 }}>
                {t('saviUi.popupIntro')}
            </Typography>
            <Button
                fullWidth
                variant="contained"
                endIcon={<ArrowForward />}
                sx={{ minHeight: 46 }}
                onClick={async () => {
                    try {
                        await (isMobile ? onOpenApp() : onOpenSidePanel());
                    } catch {
                        setError(t('saviUi.panelError'));
                    }
                }}
            >
                {isMobile ? t('saviUi.openPlayer') : t('saviUi.openStudyPanel')}
            </Button>
            {error && (
                <Typography role="alert" color="error" variant="body2" sx={{ mt: 1 }}>
                    {error}
                </Typography>
            )}
            <Box sx={{ my: 2 }}>
                <SaviCapturePanel settings={settings} />
                <SavedClips open={showNotes} toggle={setShowNotes} />
                <PersonalStats key={settings.saviCloudUrl} cloudUrl={settings.saviCloudUrl ?? ''} />
                <Button
                    fullWidth
                    onClick={() => {
                        setError(undefined);
                        void recentProblems()
                            .then(setProblems)
                            .catch(() => setError('Could not load recent alerts. Reopen the extension and retry.'));
                    }}
                >
                    Player help and recent alerts
                </Button>
                {problems && (
                    <PlayerHelp
                        open
                        problems={problems}
                        version={browser.runtime.getManifest().version}
                        onSettings={() => openSettings()}
                        onRecover={recover}
                        onClose={() => setProblems(undefined)}
                        dismiss={async (codes) => {
                            await dismissProblems(codes);
                            setProblems((prev) => prev?.filter((c) => !codes.includes(c)));
                        }}
                    />
                )}
            </Box>
            <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
                <Stack direction="row" spacing={1} alignItems="center" sx={{ mb: 0.5 }}>
                    <Translate color="primary" fontSize="small" />
                    <Typography variant="subtitle2">{t('saviUi.whileWatching')}</Typography>
                </Stack>
                <FormControlLabel
                    sx={{ display: 'flex', m: 0, justifyContent: 'space-between' }}
                    labelPlacement="start"
                    label={<Typography variant="body2">{t('saviUi.pauseToExplore')}</Typography>}
                    control={
                        <Switch
                            checked={settings.pauseOnHoverMode !== 0}
                            onChange={(_, checked) => onSettingsChanged({ pauseOnHoverMode: checked ? 1 : 0 })}
                        />
                    }
                />
                <Typography variant="caption" color="text.secondary">
                    {t('saviUi.pauseDescription')}
                </Typography>
                <Button
                    fullWidth
                    variant="text"
                    sx={{ mt: 1, justifyContent: 'space-between' }}
                    endIcon={<ArrowForward fontSize="small" />}
                    onClick={() => openSettings('subtitle-appearance')}
                >
                    {t('settings.subtitleAppearance')}
                </Button>
            </Paper>
            <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
                <Button variant="outlined" fullWidth startIcon={<Launch />} onClick={onOpenApp}>
                    {t('saviUi.openPlayer')}
                </Button>
                <Button variant="outlined" fullWidth onClick={onOpenUserGuide}>
                    {t('saviUi.watchGuide')}
                </Button>
            </Stack>
            <Box sx={{ borderTop: 1, borderColor: 'divider', pt: 1.5, display: 'flex', alignItems: 'center', gap: 1 }}>
                <Box
                    sx={{
                        width: 6,
                        height: 6,
                        borderRadius: '50%',
                        bgcolor: account.email ? 'success.main' : 'text.secondary',
                        flexShrink: 0,
                    }}
                />
                <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                >
                    {account.email ?? t('saviUi.connectAccount')}
                </Typography>
                <Button size="small" onClick={() => openSettings()}>
                    {account.email ? t('saviUi.account') : t('saviUi.signIn')}
                </Button>
            </Box>
        </Box>
    );
}
