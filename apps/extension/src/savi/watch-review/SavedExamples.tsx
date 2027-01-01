import { useEffect, useRef, useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { timeDurationDisplay } from '@/lib/util/util';
import { currentPoint, savedExamples, timed } from './saved-examples';
import { StatsAccessError } from './personal-stats';
import { reportArgs, useStatsReport } from './useStatsReport';

type Props = { cloudUrl: string; mediaId?: string; lang: string; count: number };
type Report = Awaited<ReturnType<typeof savedExamples>>;

function List({ report, cloudUrl, mediaId }: Pick<Props, 'cloudUrl' | 'mediaId'> & { report: Report }) {
    const [size, setSize] = useState(3);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState('');
    const [stale, setStale] = useState('');
    const { items, signal } = report;
    const pending = useRef<AbortController | undefined>(undefined);
    useEffect(() => () => pending.current?.abort(), []);
    async function reopen(row: Report['items'][number]) {
        if (busy || signal.aborted || pending.current) return;
        const request = new AbortController();
        pending.current = request;
        setBusy(true);
        setResult('Checking the saved line…');
        try {
            const point = await currentPoint(report, row, ...reportArgs(cloudUrl, request.signal));
            if (signal.aborted || request.signal.aborted) return;
            if (!point) {
                setStale('Saved items changed. Refresh stats to see the current list.');
                return;
            }
            const response = await browser.runtime.sendMessage({
                sender: 'savi-stats',
                message: { command: 'savi-open-saved', point, mediaId },
            });
            setResult(
                response?.ok ? 'At the saved line.' : 'Open the matching video and subtitle track, then try again.'
            );
        } catch (err) {
            if (!signal.aborted)
                setStale(
                    err instanceof StatsAccessError ? err.message : 'Could not check Saved. Refresh stats to retry.'
                );
        } finally {
            pending.current = undefined;
            setBusy(false);
        }
    }
    if (stale || !items.length)
        return <Typography role="status">{stale || 'No saved examples for this language.'}</Typography>;
    return (
        <Stack spacing={1} sx={{ overflowWrap: 'anywhere' }}>
            {items.slice(0, size).map((row) => {
                const title = row.episodeTitle || row.episodeId;
                const time = timeDurationDisplay(row.lineStartMs, row.lineEndMs, false);
                return (
                    <Stack key={row.id} alignItems="flex-start">
                        <Typography variant="caption">{title}</Typography>
                        <Typography variant="body2">{row.lineText}</Typography>
                        {timed(row) && (
                            <Button
                                size="small"
                                aria-label={'Go to ' + time + ' in ' + title}
                                disabled={busy}
                                onClick={() => void reopen(row)}
                            >
                                Go to {time}
                            </Button>
                        )}
                    </Stack>
                );
            })}
            {size < items.length && <Button onClick={() => setSize(size + 5)}>Show more saved items</Button>}
            {result && <Typography role="status">{result}</Typography>}
        </Stack>
    );
}

export default function SavedExamples({ cloudUrl, mediaId, lang, count }: Props) {
    const [open, toggle] = useState(false);
    const { report, status } = useStatsReport(cloudUrl, open, savedExamples);
    return (
        <>
            <Button sx={{ alignSelf: 'flex-start' }} aria-expanded={open} onClick={() => toggle(!open)}>
                Saved · {count}
            </Button>
            {open && status && <Typography role="status">{status}</Typography>}
            {open &&
                report &&
                (report.lang === lang ? (
                    <List key={mediaId} report={report} cloudUrl={cloudUrl} mediaId={mediaId} />
                ) : (
                    <Typography role="status">Study language changed. Refresh stats.</Typography>
                ))}
        </>
    );
}
