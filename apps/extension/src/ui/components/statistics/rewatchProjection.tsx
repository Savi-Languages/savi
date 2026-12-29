import {
    DictionaryStatisticsTrackSnapshot,
    DictionaryStatisticsRewatchProjection,
    DictionaryStatisticsRewatchSnapshot,
    DictionaryStatisticsAnkiUnknownCardsByDeck,
} from '@/lib/dictionary-statistics';
import { useTranslation } from 'react-i18next';
import { type MouseEvent, useCallback, useEffect, useState } from 'react';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import MenuItem from '@mui/material/MenuItem';
import Popover from '@mui/material/Popover';
import Switch from '@mui/material/Switch';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import ArrowDropDownIcon from '@mui/icons-material/ArrowDropDown';
import Stack from '@mui/material/Stack';
import { WaniKani, type WaniKaniUser } from '@/lib/wanikani';
import SwitchLabelWithHoverEffect from '../SwitchLabelWithHoverEffect';
import { StatRow } from './presentation';

const maxWaniKaniLevelFallback = 60;

export function hasProjectedAnkiUnknownCards(projection: DictionaryStatisticsRewatchProjection) {
    return Object.values(projection.ankiUnknownCardsByDeck ?? {}).some((count) => count > 0);
}

function clampIntegerInput(value: string, min: number, max: number) {
    const parsed = Number.parseInt(value, 10);
    if (Number.isNaN(parsed)) return min;
    return Math.max(min, Math.min(max, parsed));
}

function useWaniKaniUserInfo(apiToken: string) {
    const [userInfo, setUserInfo] = useState<WaniKaniUser>();
    const [error, setError] = useState<string>();

    useEffect(() => {
        const trimmedApiToken = apiToken.trim();
        setUserInfo(undefined);
        setError(undefined);
        if (!trimmedApiToken) return;
        void new WaniKani(trimmedApiToken)
            .user()
            .then((user) => setUserInfo(user))
            .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    }, [apiToken]);

    return { userInfo, error };
}

type KnowledgeStatsSnapshot = Pick<DictionaryStatisticsRewatchSnapshot, 'ankiDeckStats' | 'waniKaniStats'>;

export function KnowledgeStats({ snapshot }: { snapshot: KnowledgeStatsSnapshot }) {
    const { t } = useTranslation();

    if (!snapshot.ankiDeckStats.length && snapshot.waniKaniStats === undefined) return null;

    return (
        <Stack spacing={1} sx={{ mt: 0.5 }}>
            {snapshot.ankiDeckStats.length > 0 && (
                <Box>
                    <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                        {t('statistics.anki.knownDeckWords')}
                    </Typography>
                    <Stack spacing={0.5}>
                        {snapshot.ankiDeckStats.map((deckStats) => (
                            <StatRow
                                key={deckStats.deckName}
                                label={deckStats.deckName}
                                value={`${deckStats.knownWords} / ${deckStats.totalWords}`}
                            />
                        ))}
                    </Stack>
                </Box>
            )}
            {snapshot.waniKaniStats !== undefined && (
                <Box>
                    <Typography variant="subtitle2" sx={{ mb: 0.5 }}>
                        {t('statistics.waniKani.projectedWords')}
                    </Typography>
                    <StatRow
                        label={
                            snapshot.waniKaniStats.level === undefined
                                ? t('statistics.waniKani.currentKnowledge')
                                : t('statistics.waniKani.projectedLevel', { level: snapshot.waniKaniStats.level })
                        }
                        value={`${snapshot.waniKaniStats.knownWords} / ${snapshot.waniKaniStats.totalWords}`}
                    />
                </Box>
            )}
        </Stack>
    );
}

export function ProjectedRewatchSelect({
    rewatchSnapshots,
    selectedRewatch,
    onSelectedRewatchChanged,
}: {
    rewatchSnapshots: DictionaryStatisticsTrackSnapshot['rewatchSnapshots'];
    selectedRewatch: number;
    onSelectedRewatchChanged: (rewatch: number) => void;
}) {
    const { t } = useTranslation();
    return (
        <TextField
            select
            fullWidth
            size="small"
            value={selectedRewatch}
            label={t('statistics.rewatchSelect')}
            onChange={(event) => onSelectedRewatchChanged(Number(event.target.value))}
            sx={{ minWidth: 132 }}
        >
            {rewatchSnapshots.map((rewatchSnapshot) => (
                <MenuItem key={rewatchSnapshot.rewatch} value={rewatchSnapshot.rewatch}>
                    {t('statistics.rewatchOption', {
                        rewatch: rewatchSnapshot.rewatch,
                    })}
                </MenuItem>
            ))}
        </TextField>
    );
}

function ProjectedPopoverButton({
    label,
    open,
    onClick,
}: {
    label: string;
    open: boolean;
    onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
    return (
        <Button
            variant="outlined"
            size="small"
            fullWidth
            aria-haspopup="dialog"
            aria-expanded={open ? 'true' : undefined}
            endIcon={<ArrowDropDownIcon fontSize="small" />}
            onClick={onClick}
            sx={(theme) => ({
                justifyContent: 'space-between',
                minWidth: 0,
                textTransform: 'none',
                color: 'text.primary',
                borderColor: theme.palette.mode === 'light' ? 'rgba(0, 0, 0, 0.23)' : 'rgba(255, 255, 255, 0.23)',
                '&:hover': {
                    borderColor: 'text.primary',
                    backgroundColor: 'action.hover',
                },
                '& .MuiButton-endIcon': {
                    color: 'action.active',
                },
            })}
        >
            <Box component="span" sx={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {label}
            </Box>
        </Button>
    );
}

type ProjectedPopoverSource = 'anki' | 'waniKani';

export function ProjectedProjectionControls({
    unknownAnkiCardsByDeck,
    ankiAvailable,
    waniKaniAvailable,
    projection,
    waniKaniApiToken,
    onProjectionChanged,
}: {
    unknownAnkiCardsByDeck: DictionaryStatisticsAnkiUnknownCardsByDeck[];
    ankiAvailable: boolean;
    waniKaniAvailable: boolean;
    projection: DictionaryStatisticsRewatchProjection;
    waniKaniApiToken: string;
    onProjectionChanged: (projection: DictionaryStatisticsRewatchProjection) => void;
}) {
    const { t } = useTranslation();
    const [openPopover, setOpenPopover] = useState<{ source: ProjectedPopoverSource; anchorEl: HTMLElement }>();
    const { userInfo: waniKaniUserInfo, error: waniKaniUserInfoError } = useWaniKaniUserInfo(
        waniKaniAvailable ? waniKaniApiToken : ''
    );
    const projectedAnkiUnknownCardsByDeck = projection.ankiUnknownCardsByDeck ?? {};
    const ankiLearningOrAboveIsMature = projection.ankiLearningOrAboveIsMature ?? false;
    const waniKaniLevel = projection.waniKaniLevel ?? 0;
    const maxWaniKaniLevel = waniKaniUserInfo?.data.subscription.max_level_granted ?? maxWaniKaniLevelFallback;
    const waniKaniHelperText = waniKaniUserInfo
        ? ` (${waniKaniUserInfo.data.username}: ${waniKaniUserInfo.data.level}/${maxWaniKaniLevel})`
        : '';

    const updateProjection = useCallback(
        (patch: DictionaryStatisticsRewatchProjection) => onProjectionChanged({ ...projection, ...patch }),
        [onProjectionChanged, projection]
    );

    const updateProjectedAnkiUnknownCardsByDeck = useCallback(
        (deckName: string, value: string, totalUnknownCards: number) => {
            const count = clampIntegerInput(value, 0, totalUnknownCards);
            const ankiUnknownCardsByDeck = { ...(projection.ankiUnknownCardsByDeck ?? {}) };
            if (count > 0) ankiUnknownCardsByDeck[deckName] = count;
            else delete ankiUnknownCardsByDeck[deckName];
            updateProjection({ ankiUnknownCardsByDeck });
        },
        [projection.ankiUnknownCardsByDeck, updateProjection]
    );

    const openProjectionPopover = useCallback(
        (source: ProjectedPopoverSource) => (event: MouseEvent<HTMLButtonElement>) =>
            setOpenPopover({ source, anchorEl: event.currentTarget }),
        []
    );
    const closeProjectionPopover = useCallback(() => setOpenPopover(undefined), []);
    const ankiPopoverOpen = openPopover?.source === 'anki';
    const waniKaniPopoverOpen = openPopover?.source === 'waniKani';

    if (!ankiAvailable && !waniKaniAvailable) return null;

    return (
        <>
            <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                {ankiAvailable && (
                    <Box sx={{ flex: '1 1 120px', minWidth: 0 }}>
                        <ProjectedPopoverButton
                            label={t('settings.anki')}
                            open={ankiPopoverOpen}
                            onClick={openProjectionPopover('anki')}
                        />
                    </Box>
                )}
                {waniKaniAvailable && (
                    <Box sx={{ flex: '1 1 120px', minWidth: 0 }}>
                        <ProjectedPopoverButton
                            label={t('settings.dictionaryWaniKaniSection')}
                            open={waniKaniPopoverOpen}
                            onClick={openProjectionPopover('waniKani')}
                        />
                    </Box>
                )}
            </Box>
            <Popover
                disableEnforceFocus={true}
                open={ankiPopoverOpen}
                anchorEl={ankiPopoverOpen ? openPopover.anchorEl : undefined}
                onClose={closeProjectionPopover}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                transformOrigin={{ vertical: 'top', horizontal: 'center' }}
                PaperProps={{ sx: { p: 1.5, width: 320, maxWidth: 'calc(100vw - 32px)' } }}
            >
                <Stack spacing={1.5}>
                    <Typography variant="body1">{t('statistics.projectMature')}</Typography>
                    {unknownAnkiCardsByDeck.length > 0 && (
                        <Stack spacing={1}>
                            {unknownAnkiCardsByDeck.map(({ deckName, totalUnknownCards }) => (
                                <TextField
                                    key={deckName}
                                    type="number"
                                    size="small"
                                    fullWidth
                                    label={`${deckName} (${t('statistics.anki.newCardsCount', { count: totalUnknownCards })})`}
                                    value={projectedAnkiUnknownCardsByDeck[deckName] ?? 0}
                                    onChange={(event) =>
                                        updateProjectedAnkiUnknownCardsByDeck(
                                            deckName,
                                            event.target.value,
                                            totalUnknownCards
                                        )
                                    }
                                    slotProps={{
                                        htmlInput: {
                                            min: 0,
                                            max: totalUnknownCards,
                                            inputMode: 'numeric',
                                            pattern: '[0-9]*',
                                        },
                                    }}
                                />
                            ))}
                        </Stack>
                    )}
                    <SwitchLabelWithHoverEffect
                        control={
                            <Switch
                                checked={ankiLearningOrAboveIsMature}
                                onChange={(event) =>
                                    updateProjection({
                                        ankiLearningOrAboveIsMature: event.target.checked,
                                    })
                                }
                            />
                        }
                        label={t('statistics.anki.projectReviewedCards')}
                        labelPlacement="start"
                        sx={{ width: '100%', mt: -0.25 }}
                    />
                </Stack>
            </Popover>
            <Popover
                disableEnforceFocus={true}
                open={waniKaniPopoverOpen}
                anchorEl={waniKaniPopoverOpen ? openPopover.anchorEl : undefined}
                onClose={closeProjectionPopover}
                anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                transformOrigin={{ vertical: 'top', horizontal: 'center' }}
                PaperProps={{ sx: { p: 1.5, width: 320, maxWidth: 'calc(100vw - 32px)' } }}
            >
                <Stack spacing={1.5}>
                    <Typography variant="body1">{t('statistics.projectMature')}</Typography>
                    <TextField
                        type="number"
                        size="small"
                        fullWidth
                        label={`${t('statistics.waniKani.projectLevel')}${waniKaniHelperText}`}
                        value={waniKaniLevel}
                        helperText={waniKaniUserInfoError}
                        error={Boolean(waniKaniUserInfoError)}
                        onChange={(event) =>
                            updateProjection({
                                waniKaniLevel: clampIntegerInput(event.target.value, 0, maxWaniKaniLevel),
                            })
                        }
                        slotProps={{
                            htmlInput: {
                                min: 0,
                                max: maxWaniKaniLevel,
                                inputMode: 'numeric',
                                pattern: '[0-9]*',
                            },
                        }}
                    />
                </Stack>
            </Popover>
        </>
    );
}
