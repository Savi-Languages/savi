import { noteProblem } from '../player-problems';
import { useTranslation } from 'react-i18next';
// Popup panel for savi capture: shows whether an episode capture is
// running and offers explicit start/stop. Auto-capture (the
// saviCaptureEnabled setting) makes this optional in the common case,
// but an explicit stop affordance is required and manual start covers
// auto-capture being disabled.

import { useCallback, useEffect, useState } from 'react';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Paper from '@mui/material/Paper';
import FiberManualRecordIcon from '@mui/icons-material/FiberManualRecord';
import StopIcon from '@mui/icons-material/Stop';
import { AsbplayerSettings } from '@project/common/settings';
import { storedAccount } from '../account';
import { SaviCaptureState, SaviCommand, SaviCaptureStateMessage, SaviRequestStartMessage } from '../messages';

interface Props {
    settings: AsbplayerSettings;
}

const queryCaptureState = async (): Promise<SaviCaptureState> => {
    const command: SaviCommand<SaviCaptureStateMessage> = {
        sender: 'savi-popup',
        message: { command: 'savi-capture-state' },
    };

    const result = await browser.runtime.sendMessage(command);
    if (typeof result?.active !== 'boolean') throw Error('Recording status unavailable.');
    return result;
};

const SaviCapturePanel = ({ settings }: Props) => {
    const { t } = useTranslation();
    const [captureState, setCaptureState] = useState<SaviCaptureState>({ active: false });
    const [unavailable, setUnavailable] = useState(true);
    const [lastResult, setLastResult] = useState<string>();
    const [signedIn, setSignedIn] = useState<boolean>(false);

    useEffect(() => {
        void storedAccount().then((account) => setSignedIn(account !== undefined));
    }, []);

    const refreshState = useCallback(() => {
        queryCaptureState().then(
            (state) => {
                setCaptureState(state);
                setUnavailable(false);
            },
            () => setUnavailable(true)
        );
    }, []);

    useEffect(() => {
        refreshState();
        const interval = setInterval(refreshState, 1000);
        return () => clearInterval(interval);
    }, [refreshState]);

    const handleStart = useCallback(async () => {
        setLastResult(undefined);
        const [currentTab] = await browser.tabs.query({ active: true, currentWindow: true });

        if (currentTab?.id === undefined) {
            return;
        }

        const command: SaviCommand<SaviRequestStartMessage> = {
            sender: 'savi-popup',
            message: { command: 'savi-request-start', tabId: currentTab.id },
        };
        const response = await browser.runtime.sendMessage(command);

        if (response?.requested !== true) {
            noteProblem('subtitles');
            setLastResult('Check the active video and load a subtitle track, then retry.');
        }

        refreshState();
    }, [refreshState]);

    const handleStop = useCallback(async () => {
        const command: SaviCommand<{ command: 'savi-stop-capture' }> = {
            sender: 'savi-popup',
            message: { command: 'savi-stop-capture' },
        };
        const response = await browser.runtime.sendMessage(command);

        if (response?.stopped) {
            // The episode summary is shown as a toast in the captured tab
            // once the daemon finishes stitching.
            setLastResult('Savi: finishing episode…');
        } else {
            noteProblem('capture');
            setLastResult('Could not confirm completion. Check the recording before retrying.');
        }

        refreshState();
    }, [refreshState]);

    const run = (action: () => Promise<void>) => {
        void action().catch(() => {
            noteProblem('connection');
            setLastResult('Connection interrupted. Check recording status before retrying.');
            refreshState();
        });
    };

    // Configured = a daemon URL plus SOME credential: the signed-in account
    // (preferred) or the legacy LAN token (transition fallback).
    if (!settings.saviDaemonUrl.trim() || (!signedIn && !settings.saviDaemonToken.trim())) {
        return <Typography>Connect your desktop in Settings to record.</Typography>;
    }

    if (unavailable)
        return (
            <Typography role="status">
                Recording status unavailable.
                <Button
                    onClick={() => {
                        noteProblem('connection');
                        refreshState();
                    }}
                >
                    Check again
                </Button>
            </Typography>
        );
    return (
        <Paper variant="outlined" sx={{ padding: 1.5, borderColor: captureState.active ? 'error.main' : 'divider' }}>
            <Typography variant="overline" color="text.secondary" sx={{ fontSize: 10, letterSpacing: '0.12em' }}>
                {t('saviUi.relistenLater')}
            </Typography>
            <Stack direction="row" spacing={1} alignItems="center">
                <FiberManualRecordIcon color={captureState.active ? 'error' : 'disabled'} fontSize="small" />
                <Typography role="status" variant="body2" sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>
                    {captureState.active
                        ? `${t('saviUi.recording')} ${captureState.title ?? ''}`
                        : (lastResult ?? t('saviUi.captureIdle'))}
                </Typography>
                {captureState.active ? (
                    <Button size="small" variant="contained" startIcon={<StopIcon />} onClick={() => run(handleStop)}>
                        {t('saviUi.stop')}
                    </Button>
                ) : (
                    <Button
                        size="small"
                        variant="outlined"
                        startIcon={<FiberManualRecordIcon />}
                        onClick={() => run(handleStart)}
                    >
                        {t('saviUi.record')}
                    </Button>
                )}
            </Stack>
        </Paper>
    );
};

export default SaviCapturePanel;
