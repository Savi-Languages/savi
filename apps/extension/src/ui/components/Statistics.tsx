import { DictionaryProvider } from '@/lib/dictionary-db';
import {
    DictionaryStatisticsSentence,
    DictionaryStatisticsSnapshot,
    DictionaryStatisticsRewatchProjection,
    DictionaryStatisticsRewatchProjectionsByTrack,
    processDictionaryStatisticsSnapshot,
} from '@/lib/dictionary-statistics';
import { AsbplayerSettings, dictionaryTrackEnabled } from '@/lib/settings';
import StatisticsSentenceDetailsDialog from '@/ui/components/StatisticsSentenceDetailsDialog';
import { Trans, useTranslation } from 'react-i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import CircularProgress from '@mui/material/CircularProgress';
import IconButton from '@mui/material/IconButton';
import Paper from '@mui/material/Paper';
import Typography from '@mui/material/Typography';
import { SxProps, type Theme } from '@mui/material/styles';
import Stack from '@mui/material/Stack';
import BarChartIcon from '@mui/icons-material/BarChart';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import PictureInPictureAltIcon from '@mui/icons-material/PictureInPictureAlt';
import Link from '@mui/material/Link';
import PersonalStats from '@/savi/watch-review/PersonalStats';
import { StatisticsSelector } from './statistics/presentation';
import { TrackSnapshot } from './statistics/TrackSnapshot';
import type { SentenceDialogState } from './statistics/types';

export interface MediaInfo {
    sourceString: string;
}

export interface StatisticsProps {
    mediaId?: string;
    dictionaryProvider: DictionaryProvider;
    settings: AsbplayerSettings;
    hasSubtitles: boolean;
    onOpenInNewWindow?: () => void;
    onOpenOverlay: (mediaId: string) => void;
    onViewAnnotationSettings: () => void;
    onSeekWasRequested?: (mediaId: string) => Promise<void>;
    onMineWasRequested?: (mediaId: string) => Promise<void>;
    mediaInfoFetcher?: (mediaId: string) => Promise<MediaInfo>;
    contentPadding?: number;
    sx?: SxProps<Theme>;
}

const CenteredBox: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    return (
        <Box
            sx={{
                display: 'flex',
                width: '100%',
                height: '100%',
                alignItems: 'center',
                justifyContent: 'center',
                alignContent: 'center',
                justifyItems: 'center',
            }}
        >
            {children}
        </Box>
    );
};

export default function Statistics({
    mediaId,
    dictionaryProvider,
    settings,
    hasSubtitles,
    mediaInfoFetcher,
    onOpenInNewWindow,
    onOpenOverlay,
    onViewAnnotationSettings,
    onSeekWasRequested,
    onMineWasRequested,
    contentPadding = 0,
    sx,
}: StatisticsProps) {
    const { t } = useTranslation();
    const [mediaInfo, setMediaInfo] = useState<MediaInfo>();
    const [statisticsSnapshot, setStatisticsSnapshot] = useState<DictionaryStatisticsSnapshot>();
    const [statisticsSnapshotLoaded, setStatisticsSnapshotLoaded] = useState(false);
    const [selectedTrack, setSelectedTrack] = useState<number>();
    const [generationRequested, setGenerationRequested] = useState(false);
    const [selectedRewatchesByTrack, setSelectedRewatchesByTrack] = useState<Record<number, number>>({});
    const [rewatchProjectionsByTrack, setRewatchProjectionsByTrack] =
        useState<DictionaryStatisticsRewatchProjectionsByTrack>({});
    const [sentenceDialogState, setSentenceDialogState] = useState<SentenceDialogState>();
    const trackSnapshots = useMemo(
        () =>
            statisticsSnapshotLoaded
                ? processDictionaryStatisticsSnapshot(statisticsSnapshot, rewatchProjectionsByTrack)
                : undefined,
        [statisticsSnapshot, statisticsSnapshotLoaded, rewatchProjectionsByTrack]
    );
    // Keep a ref to the latest snapshots so callbacks that only read them at call time (e.g. mining a
    // sentence) can stay referentially stable across the frequent snapshot updates.
    const trackSnapshotsRef = useRef(trackSnapshots);
    trackSnapshotsRef.current = trackSnapshots;
    const hasSnapshots = trackSnapshots && trackSnapshots.length > 0;
    const loadingSnapshots = !statisticsSnapshotLoaded;
    const allTrackProgressComplete = useMemo(
        () => hasSnapshots && trackSnapshots.every((s) => s.progress.current >= s.progress.total),
        [hasSnapshots, trackSnapshots]
    );
    const isGenerating = generationRequested && (!hasSnapshots || !allTrackProgressComplete);

    useEffect(() => {
        setMediaInfo(undefined);
        setStatisticsSnapshot(undefined);
        setStatisticsSnapshotLoaded(false);
        setSelectedTrack(undefined);
        setSelectedRewatchesByTrack({});
        setRewatchProjectionsByTrack({});
    }, [mediaId]);

    useEffect(() => {
        const unsubscribeStatistics = dictionaryProvider.onStatisticsSnapshot(
            (snapshot?: DictionaryStatisticsSnapshot) => {
                if (!snapshot) {
                    setMediaInfo(undefined);
                    setStatisticsSnapshot(undefined);
                    setStatisticsSnapshotLoaded(true);
                    setGenerationRequested(false);
                    return;
                }

                if (mediaId === snapshot.mediaId) {
                    if (mediaInfoFetcher) {
                        mediaInfoFetcher(snapshot.mediaId).then(setMediaInfo);
                    } else {
                        setMediaInfo(undefined);
                    }
                    // Disabled dictionaries leave gaps in the subtitle track numbers.
                    // Keep the learner's track when another dictionary disappears.
                    if (snapshot.snapshots.length > 0) {
                        setSelectedTrack((track) =>
                            snapshot.snapshots.some((row) => row.track === track) ? track : snapshot.snapshots[0].track
                        );
                    }
                    setStatisticsSnapshot(snapshot);
                    setStatisticsSnapshotLoaded(true);
                }
            }
        );
        const unsubscribeGeneration = dictionaryProvider.onRequestStatisticsGeneration(() => {
            setGenerationRequested(true);
        });
        if (mediaId !== undefined) {
            void dictionaryProvider.requestStatisticsSnapshot(mediaId);
        }
        return () => {
            unsubscribeStatistics();
            unsubscribeGeneration();
        };
    }, [dictionaryProvider, mediaInfoFetcher, mediaId]);

    useEffect(() => {
        if (allTrackProgressComplete) setGenerationRequested(false);
    }, [allTrackProgressComplete]);

    const handleGenerate = useCallback(() => {
        setGenerationRequested(true);
        void dictionaryProvider.requestStatisticsGeneration(mediaId);
    }, [dictionaryProvider, mediaId]);

    useEffect(() => {
        if (!generationRequested) return;
        if (hasSnapshots) return;
        const timeout = setTimeout(() => {
            setGenerationRequested(false);
        }, 5000);
        return () => clearTimeout(timeout);
    }, [generationRequested, hasSnapshots, trackSnapshots]);

    const handleSelectedRewatchChanged = useCallback((track: number, rewatch: number) => {
        setSelectedRewatchesByTrack((current) => ({ ...current, [track]: rewatch }));
    }, []);
    const handleRewatchProjectionChanged = useCallback(
        (track: number, projection: DictionaryStatisticsRewatchProjection) => {
            setRewatchProjectionsByTrack((current) => ({ ...current, [track]: projection }));
        },
        []
    );
    const handleCloseSentenceBucketDetails = useCallback(() => setSentenceDialogState(undefined), []);
    const handleSeekSentence = useCallback(
        (sentence: DictionaryStatisticsSentence) => {
            if (mediaId === undefined) return;
            void dictionaryProvider.requestStatisticsSeek(mediaId, sentence.start);
            onSeekWasRequested?.(mediaId);
        },
        [dictionaryProvider, mediaId, onSeekWasRequested]
    );
    const handleMineSentence = useCallback(
        async (sentence: DictionaryStatisticsSentence) => {
            if (mediaId === undefined) return;
            const trackSnapshot = trackSnapshotsRef.current?.find((candidate) => candidate.track === sentence.track);
            if (!trackSnapshot || trackSnapshot.progress.current < trackSnapshot.progress.total) return;
            await onMineWasRequested?.(mediaId);
            await Promise.resolve(dictionaryProvider.requestStatisticsMineSentences(mediaId, [sentence.index]));
        },
        [dictionaryProvider, onMineWasRequested, mediaId]
    );
    const canGenerateStatistics = useMemo(
        () => settings.dictionaryTracks.some((dt) => dictionaryTrackEnabled(dt)),
        [settings]
    );
    const trackSnapshot = trackSnapshots?.find((row) => row.track === selectedTrack) ?? trackSnapshots?.[0];

    return (
        <Paper
            square
            sx={{
                display: 'flex',
                flexDirection: 'column',
                flexGrow: 1,
                gap: 2,
                boxShadow: 'none',
                ...(sx ?? {}),
            }}
        >
            <PersonalStats key={settings.saviCloudUrl} cloudUrl={settings.saviCloudUrl ?? ''} mediaId={mediaId} />
            {!loadingSnapshots && !hasSnapshots && (
                <Stack
                    spacing={2}
                    sx={{
                        p: 2,
                        display: 'flex',
                        width: '100%',
                        height: '100%',
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    <Typography variant="h6" align="center">
                        {canGenerateStatistics && hasSubtitles && t('statistics.empty')}
                        {canGenerateStatistics && !hasSubtitles && t('landing.noSubtitles')}
                        {!canGenerateStatistics && (
                            <Trans
                                i18nKey={'statistics.gettingStarted'}
                                components={[
                                    <Link key={0} href={'#'} onClick={onViewAnnotationSettings}>
                                        settings
                                    </Link>,
                                ]}
                            />
                        )}
                    </Typography>
                    <Button
                        variant="contained"
                        onClick={handleGenerate}
                        disabled={!hasSubtitles || !canGenerateStatistics}
                        loading={isGenerating}
                        startIcon={<BarChartIcon />}
                    >
                        {t('statistics.generate')}
                    </Button>
                </Stack>
            )}

            {loadingSnapshots && (
                <CenteredBox>
                    <CircularProgress />
                </CenteredBox>
            )}

            {hasSnapshots && (
                <Box sx={{ display: 'flex', flexDirection: 'column', gap: 3, px: contentPadding, pb: contentPadding }}>
                    <Box
                        sx={{
                            position: 'sticky',
                            top: 0,
                            zIndex: 1,
                            display: 'flex',
                            flexDirection: 'row',
                            backgroundColor: 'background.paper',
                            backgroundImage: 'var(--Paper-overlay, none)',
                            mx: contentPadding === 0 ? 0 : -contentPadding,
                            px: contentPadding,
                            py: contentPadding / 2,
                        }}
                    >
                        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 1, pt: 0.5, flexGrow: 1 }}>
                            {mediaInfo?.sourceString && <Typography variant="h5">{mediaInfo?.sourceString}</Typography>}
                            {trackSnapshot && (
                                <StatisticsSelector<number>
                                    selected={trackSnapshot.track}
                                    onSelect={setSelectedTrack}
                                    options={trackSnapshots.map(({ track }) => ({
                                        value: track,
                                        label: t('settings.subtitleTrackChoice', { trackNumber: track + 1 }),
                                    }))}
                                />
                            )}
                        </Box>
                        <Box
                            sx={{
                                display: 'flex',
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 0.5,
                            }}
                        >
                            {mediaId && (
                                <Box>
                                    <IconButton>
                                        <PictureInPictureAltIcon onClick={() => onOpenOverlay(mediaId)} />
                                    </IconButton>
                                </Box>
                            )}
                            {onOpenInNewWindow && (
                                <Box>
                                    <IconButton>
                                        <OpenInNewIcon onClick={onOpenInNewWindow} />
                                    </IconButton>
                                </Box>
                            )}
                        </Box>
                    </Box>
                    {trackSnapshot && statisticsSnapshot && (
                        <TrackSnapshot
                            cloudUrl={settings.saviCloudUrl ?? ''}
                            trackSnapshot={trackSnapshot}
                            statisticsSnapshot={statisticsSnapshot}
                            onSelectedRewatchChanged={handleSelectedRewatchChanged}
                            onRewatchProjectionChanged={handleRewatchProjectionChanged}
                            onSentenceDialogState={setSentenceDialogState}
                            selectedRewatchesByTrack={selectedRewatchesByTrack}
                            rewatchProjection={rewatchProjectionsByTrack[trackSnapshot.track] ?? {}}
                        />
                    )}
                </Box>
            )}
            {sentenceDialogState !== undefined && (
                <StatisticsSentenceDetailsDialog
                    open
                    title={sentenceDialogState.title}
                    subtitles={sentenceDialogState.subtitles}
                    entries={sentenceDialogState.entries}
                    totalSentences={sentenceDialogState.totalSentences}
                    miningEnabled={sentenceDialogState.miningEnabled}
                    dictionaryTracks={settings.dictionaryTracks}
                    highlightedSentenceIndex={sentenceDialogState.highlightedSentenceIndex}
                    miningDisabledReason={t('statistics.miningDisabledUntilComplete')}
                    onClose={handleCloseSentenceBucketDetails}
                    onSeekToSentence={handleSeekSentence}
                    onMineSentence={handleMineSentence}
                />
            )}
        </Paper>
    );
}
