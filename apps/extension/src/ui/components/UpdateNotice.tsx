import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Paper, Stack, Typography } from '@mui/material';
import { deferUpdate, readUpdateNotice } from '@/services/update-alert';

type Notice = Awaited<ReturnType<typeof readUpdateNotice>>;

function timestamp(seconds: number) {
    const total = Math.floor(seconds);
    const fields = [Math.floor(total / 60) % 60, total % 60];
    if (total >= 3600) fields.unshift(Math.floor(total / 3600));
    return fields.map((v) => String(v).padStart(2, '0')).join(':');
}

export default function UpdateNotice() {
    const [notice, setNotice] = useState<Notice>();
    const [expanded, setExpanded] = useState(false);
    const [busy, setBusy] = useState(false);
    const [status, setStatus] = useState('');
    const generation = useRef<symbol | null>(null);
    const refresh = useCallback(async () => {
        const id = Symbol();
        generation.current = id;
        const value = await readUpdateNotice();
        if (id === generation.current) setNotice(value);
    }, []);
    useEffect(() => {
        const load = () => void refresh().catch(() => {});
        load();
        const changed = (changes: Record<string, unknown>, area: string) => {
            if (area !== 'local') return;
            if ('saviAccount' in changes) {
                setNotice(undefined);
                setStatus('');
                setExpanded(false);
                load();
            } else if (Object.keys(changes).some((key) => key.startsWith('soak.update.'))) load();
        };
        browser.storage.onChanged.addListener(changed);
        return () => {
            generation.current = null;
            browser.storage.onChanged.removeListener(changed);
        };
    }, [refresh]);

    const { version, position, deferred } = notice ?? {};
    if (!version && !position && !status) return null;
    const act = async (action: 'save' | 'restore' | 'forget' | 'later') => {
        setBusy(true);
        setStatus('');
        try {
            if (action !== 'later') {
                const result = await browser.runtime.sendMessage({
                    sender: 'savi-popup',
                    message: {
                        command: 'savi-update-position',
                        action,
                        version,
                        salt: position?.salt,
                    },
                });
                if (result?.ok !== true) throw Error();
            }
            if (version && action === 'later') {
                await deferUpdate(version);
                setExpanded(false);
            }
            await refresh();
            if (action === 'restore') setStatus('Position restored.');
        } catch {
            setStatus(
                action === 'restore'
                    ? 'Could not restore. Refresh the video tab, reopen the same media and reselect the same subtitle files. Check file access and pause the video before retrying.'
                    : action === 'save'
                      ? 'Could not save. Open one supported video with text subtitles in this tab and finish recording before retrying.'
                      : 'Could not update this choice. Reopen the extension and retry.'
            );
        } finally {
            setBusy(false);
        }
    };
    return (
        <Paper variant="outlined" sx={{ p: 1.5, mb: 2 }}>
            <Stack spacing={1}>
                {version &&
                    (deferred && !expanded ? (
                        <Button disabled={busy} onClick={() => setExpanded(true)}>
                            Show deferred update
                        </Button>
                    ) : (
                        <>
                            <Typography variant="subtitle2">Extension update available</Typography>
                            <Typography variant="body2">
                                Choose Later to keep watching. Your browser applies the update when the extension
                                reloads. Finish any recordings before restarting. You can save one position on this
                                device for 24 hours.
                            </Typography>
                            {!position && (
                                <Button disabled={busy} onClick={() => act('save')}>
                                    Save position for update
                                </Button>
                            )}
                            <Button disabled={busy} onClick={() => act('later')}>
                                Later
                            </Button>
                        </>
                    ))}
                {position && (
                    <>
                        <Typography variant="body2">
                            Saved at {timestamp(position.seconds)}. Reopen the same video and select the same subtitles.
                            If file access expired, allow it again and reselect the files.
                        </Typography>
                        <Button disabled={busy} onClick={() => act('restore')}>
                            Restore position
                        </Button>
                        <Button disabled={busy} onClick={() => act('forget')}>
                            Forget saved position
                        </Button>
                    </>
                )}
                {status && (
                    <Typography role="status" variant="body2">
                        {status}
                    </Typography>
                )}
            </Stack>
        </Paper>
    );
}
