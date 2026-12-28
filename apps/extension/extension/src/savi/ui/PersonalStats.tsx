import { useEffect, useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { currentAccessToken, storedAccount } from '../account';
import { getCachedRoamingSettings, ROAMING_CACHE_KEY } from '../cloud-settings';
import { resolveCloudBase } from '../cloud-client';
import { localStatsDay, personalStats } from '../personal-stats';

export default function PersonalStats({ cloudUrl }: { cloudUrl: string }) {
    const [open, toggle] = useState(false);
    const [revision, retry] = useState(0);
    const [report, show] = useState<Awaited<ReturnType<typeof personalStats>>>();
    const [status, setStatus] = useState('');
    useEffect(() => {
        if (!open) return;
        let controller: AbortController | undefined;
        let timer: ReturnType<typeof setTimeout>;
        const load = () => {
            clearTimeout(timer);
            controller?.abort();
            controller = new AbortController();
            const { signal } = controller;
            show(undefined);
            setStatus('Loading stats…');
            timer = setTimeout(load, Math.max(1, localStatsDay().toMs - Date.now()));
            void personalStats(
                resolveCloudBase(cloudUrl),
                async () => ({
                    owner: (await storedAccount())?.userId,
                    language: (await getCachedRoamingSettings()).targetLanguage,
                }),
                currentAccessToken,
                signal
            )
                .then((data) => {
                    if (!signal.aborted) {
                        show(data);
                        setStatus('');
                    }
                })
                .catch((e) => {
                    if (!signal.aborted)
                        setStatus(
                            e?.message?.startsWith('Sign in') ? 'Sign in to see personal stats.' : 'Stats unavailable.'
                        );
                });
        };
        const changed = (changes: Record<string, unknown>) => {
            if ('saviAccount' in changes || ROAMING_CACHE_KEY in changes) load();
        };
        browser.storage.onChanged.addListener(changed);
        window.addEventListener('focus', load);
        load();
        return () => {
            clearTimeout(timer);
            controller?.abort();
            browser.storage.onChanged.removeListener(changed);
            window.removeEventListener('focus', load);
        };
    }, [open, cloudUrl, revision]);
    return (
        <>
            <Button
                fullWidth
                aria-expanded={open}
                onClick={() => {
                    show(undefined);
                    toggle(!open);
                }}
            >
                Personal stats
            </Button>
            {open && (
                <Stack sx={{ my: 1 }} spacing={1}>
                    {status && <Typography role="status">{status}</Typography>}
                    {report && (
                        <>
                            <Typography variant="subtitle2">
                                {report.lang.toUpperCase()} · Measured today · {Math.round(report.measuredMs / 60000)}{' '}
                                min
                            </Typography>
                            <Typography>Known words · {report.known ?? 'Unavailable'}</Typography>
                            <Typography>Saved · {report.saved}</Typography>
                            <Typography>Episode cards due · {report.due}</Typography>
                            <Typography variant="caption">
                                Synced activity. Excludes imported time and local clip history.
                            </Typography>
                        </>
                    )}
                    <Button onClick={() => retry((n) => n + 1)}>Refresh stats</Button>
                </Stack>
            )}
        </>
    );
}
