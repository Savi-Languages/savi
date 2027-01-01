import { useMemo, useState } from 'react';
import { Button, Stack, Typography } from '@mui/material';
import type { DictionaryStatisticsRawTrackSnapshot } from '@/lib/dictionary-statistics';
import { trackIndex, trackWords } from './track-index';
import { useStatsReport } from './useStatsReport';

const status = { known: 'Known', word_box: 'Learning', new: 'New' };

export default function TrackReview({
    cloudUrl,
    snapshot,
}: {
    cloudUrl: string;
    snapshot: DictionaryStatisticsRawTrackSnapshot;
}) {
    const ready = snapshot.progress.current >= snapshot.progress.total;
    const { report, refresh, status: message } = useStatsReport(cloudUrl, ready, trackIndex);
    const [limit, setLimit] = useState(8);
    const result = useMemo(
        () => report && trackWords(snapshot.stats.sentences, snapshot.track, report.index),
        [report, snapshot]
    );
    if (!ready) return <Typography role="status">Waiting for subtitle analysis…</Typography>;
    return (
        <Stack spacing={1} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            {message && <Typography role="status">{message}</Typography>}
            {report && result && (
                <>
                    <Typography variant="h6">
                        Track {snapshot.track + 1} · {report.lang.toUpperCase()} study words
                    </Typography>
                    {!result.analysed ? (
                        <Typography>No word analysis available for this track.</Typography>
                    ) : !result.words.length ? (
                        <Typography>No matching words in your study language.</Typography>
                    ) : (
                        <>
                            <Typography>
                                Known · {result.known} &nbsp; Learning · {result.learning}
                            </Typography>
                            <Stack direction="row" spacing={1}>
                                {[
                                    ['Due by today', result.today],
                                    ['By tomorrow', result.tomorrow],
                                    ['Within 7 days', result.week],
                                ].map(([label, count]) => (
                                    <Stack
                                        key={label}
                                        sx={{ flex: 1, border: 1, borderColor: 'divider', borderRadius: 1, p: 1 }}
                                    >
                                        <Typography variant="caption">{label}</Typography>
                                        <Typography variant="h6">{count}</Typography>
                                    </Stack>
                                ))}
                            </Stack>
                            <Typography variant="caption">
                                Word reviews include overdue items. Each window counts a word once.
                            </Typography>
                            <Stack component="ul" spacing={1} sx={{ listStyle: 'none', p: 0 }}>
                                {result.words.slice(0, limit).map(({ lemma, bucket, due }) => (
                                    <Stack
                                        component="li"
                                        key={lemma}
                                        direction="row"
                                        spacing={1}
                                        justifyContent="space-between"
                                    >
                                        <Typography lang={report.lang} sx={{ minWidth: 0 }}>
                                            {lemma}
                                        </Typography>
                                        <Typography
                                            variant="body2"
                                            sx={{ textAlign: 'right', flexShrink: 0, maxWidth: '58%' }}
                                        >
                                            {status[bucket]} ·{' '}
                                            {due === undefined ? 'Unscheduled' : new Date(due).toLocaleDateString()}
                                        </Typography>
                                    </Stack>
                                ))}
                            </Stack>
                            {result.words.length > limit && (
                                <Button onClick={() => setLimit((n) => n + 8)}>Show more words</Button>
                            )}
                        </>
                    )}
                </>
            )}
            <Button onClick={refresh}>Refresh track words</Button>
        </Stack>
    );
}
