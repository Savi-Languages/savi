import { useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import { personalStats } from './personal-stats';
import SavedExamples from './SavedExamples';
import { useStatsReport } from './useStatsReport';

export default function PersonalStats({ cloudUrl, mediaId }: { cloudUrl: string; mediaId?: string }) {
    const [open, toggle] = useState(false);
    const { report, status, refresh } = useStatsReport(cloudUrl, open, personalStats);
    return (
        <>
            <Button fullWidth aria-expanded={open} onClick={() => toggle(!open)}>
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
                            <SavedExamples
                                cloudUrl={cloudUrl}
                                mediaId={mediaId}
                                count={report.saved}
                                lang={report.lang}
                            />
                            <Typography>Episode cards due · {report.due}</Typography>
                            <Typography variant="caption">
                                Synced activity. Excludes imported time and local clip history.
                            </Typography>
                        </>
                    )}
                    <Button onClick={refresh}>Refresh stats</Button>
                </Stack>
            )}
        </>
    );
}
