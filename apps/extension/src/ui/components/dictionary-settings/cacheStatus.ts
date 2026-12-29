import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
    DictionaryBuildAnkiCacheProgress,
    DictionaryBuildAnkiCacheState,
    DictionaryBuildAnkiCacheStateError,
    DictionaryBuildAnkiCacheStateErrorBuildExpirationData,
    DictionaryBuildAnkiCacheStateErrorCode,
    DictionaryBuildAnkiCacheStateErrorTrackNumberData,
    DictionaryBuildAnkiCacheStateType,
    DictionaryBuildAnkiCacheStats,
    DictionaryBuildWaniKaniCacheProgress,
    DictionaryBuildWaniKaniCacheState,
    DictionaryBuildWaniKaniCacheStateError,
    DictionaryBuildWaniKaniCacheStateErrorCode,
    DictionaryBuildWaniKaniCacheStateType,
    DictionaryBuildWaniKaniCacheStats,
} from '@/lib/message';
import { humanReadableTime, localizedDate } from '@/lib/util';

interface StateWithArrivalTime<T> {
    state: T;
    receivedAt: number;
}

export const useBuildAnkiCacheState: () => {
    severity: 'error' | 'info';
    msg: string;
    setBuildAnkiCacheState: (state: DictionaryBuildAnkiCacheState | undefined) => void;
} = () => {
    const { t } = useTranslation();
    const [buildAnkiCacheState, setBuildAnkiCacheStateWithArrivalTime] =
        useState<StateWithArrivalTime<DictionaryBuildAnkiCacheState>>();
    const setBuildAnkiCacheState = useCallback((state: DictionaryBuildAnkiCacheState | undefined) => {
        setBuildAnkiCacheStateWithArrivalTime(state === undefined ? undefined : { state, receivedAt: Date.now() });
    }, []);
    let msg: string = '';

    if (buildAnkiCacheState !== undefined) {
        const { state, receivedAt } = buildAnkiCacheState;

        switch (state.type) {
            case DictionaryBuildAnkiCacheStateType.error:
                const error = state.body as DictionaryBuildAnkiCacheStateError;
                switch (error.code) {
                    case DictionaryBuildAnkiCacheStateErrorCode.concurrentBuild:
                        msg = t('settings.dictionaryBuildInProgress', {
                            time: localizedDate(
                                (error.data as DictionaryBuildAnkiCacheStateErrorBuildExpirationData).expiration
                            ),
                        });
                        break;
                    case DictionaryBuildAnkiCacheStateErrorCode.noAnki:
                        msg = t('settings.dictionaryBuildAnkiError');
                        break;
                    case DictionaryBuildAnkiCacheStateErrorCode.noYomitan:
                        msg = t('settings.dictionaryBuildYomitanError', {
                            trackNumber: (error.data as DictionaryBuildAnkiCacheStateErrorTrackNumberData).track + 1,
                        });
                        break;
                    case DictionaryBuildAnkiCacheStateErrorCode.failedToSyncTrackStates:
                    case DictionaryBuildAnkiCacheStateErrorCode.failedToBuild:
                    default:
                        msg = error.msg ? t('info.error', { message: error.msg }) : t('info.errorNoMessage');
                        break;
                }
                break;
            case DictionaryBuildAnkiCacheStateType.start:
                msg = t('settings.dictionaryBuildAnkiStarted');
                break;
            case DictionaryBuildAnkiCacheStateType.progress:
                const progress = state.body as DictionaryBuildAnkiCacheProgress;
                const rate = progress.current / (receivedAt - progress.buildTimestamp);
                const eta = rate ? Math.ceil((progress.total - progress.current) / rate) : 0;
                msg = `${progress.forAnkiSync ? `${t('settings.dictionaryBuildAnkiStarted')}: ` : ''}${progress.current.toLocaleString('en-US')} / ${t('settings.dictionaryBuildModifiedCards', { numCards: progress.total.toLocaleString('en-US') })} [ETA: ${localizedDate(receivedAt + eta)} (${humanReadableTime(eta)})]`;
                break;
            case DictionaryBuildAnkiCacheStateType.stats:
                const stats = state.body as DictionaryBuildAnkiCacheStats;
                const parts: string[] = [];
                if (stats.tracksToBuild !== undefined) {
                    parts.push(
                        t('settings.dictionaryBuildAnkiTracks', {
                            tracks: stats.tracksToBuild.map((track) => `#${track + 1}`).join(', '),
                        })
                    );
                }
                if (stats.modifiedCards !== undefined) {
                    parts.push(
                        `${t('settings.dictionaryBuildModifiedCards', { numCards: stats.modifiedCards.toLocaleString('en-US') })}`
                    );
                }
                if (stats.tracksToClear?.length && stats.orphanedCards !== undefined) {
                    parts.push(
                        t('settings.dictionaryBuildOrphanedCards', {
                            numCards: stats.orphanedCards.toLocaleString('en-US'),
                            tracks: stats.tracksToClear.map((track) => `#${track + 1}`).join(', '),
                        })
                    );
                }
                const duration = Math.floor((receivedAt - stats.buildTimestamp) / 1000);
                if (duration > 0) {
                    parts.push(`[${duration.toLocaleString('en-US')}s]`);
                }
                msg = parts.join(' | ');
                break;
        }
    }

    return {
        severity: buildAnkiCacheState?.state.type === DictionaryBuildAnkiCacheStateType.error ? 'error' : 'info',
        msg,
        setBuildAnkiCacheState,
    };
};

export const useBuildWaniKaniCacheState: () => {
    severity: 'error' | 'info';
    msg: string;
    setBuildWaniKaniCacheState: (state: DictionaryBuildWaniKaniCacheState | undefined) => void;
} = () => {
    const { t } = useTranslation();
    const [buildWaniKaniCacheStates, setBuildWaniKaniCacheStates] = useState<
        Map<number, StateWithArrivalTime<DictionaryBuildWaniKaniCacheState>>
    >(() => new Map());
    const setBuildWaniKaniCacheState = useCallback((state: DictionaryBuildWaniKaniCacheState | undefined) => {
        if (state === undefined) {
            setBuildWaniKaniCacheStates(new Map());
            return;
        }

        setBuildWaniKaniCacheStates((prev) => {
            const tracks = new Map(prev);
            tracks.set(state.body.track, { state, receivedAt: Date.now() });
            return tracks;
        });
    }, []);

    const formatTrack = (track: number) => {
        return t('settings.dictionaryBuildWaniKaniTrack', { trackNumber: track + 1 });
    };
    const formatTrackMessage = (
        stateWithArrivalTime: StateWithArrivalTime<DictionaryBuildWaniKaniCacheState>
    ): string => {
        const { state, receivedAt } = stateWithArrivalTime;
        const track = state.body.track;
        const trackMessage = formatTrack(track);
        const withTrack = (message: string) => {
            return `${trackMessage}: ${message}`;
        };

        switch (state.type) {
            case DictionaryBuildWaniKaniCacheStateType.error: {
                const error = state.body as DictionaryBuildWaniKaniCacheStateError;
                switch (error.code) {
                    case DictionaryBuildWaniKaniCacheStateErrorCode.concurrentBuild:
                        return withTrack(
                            t('settings.dictionaryBuildInProgress', {
                                time: localizedDate(
                                    (error.data as DictionaryBuildAnkiCacheStateErrorBuildExpirationData).expiration
                                ),
                            })
                        );
                    case DictionaryBuildWaniKaniCacheStateErrorCode.invalidWaniKaniToken:
                        return t('settings.dictionaryBuildWaniKaniTokenInvalidError', {
                            trackNumber: track + 1,
                        });
                    case DictionaryBuildWaniKaniCacheStateErrorCode.noYomitan:
                        return t('settings.dictionaryBuildYomitanError', {
                            trackNumber: track + 1,
                        });
                    case DictionaryBuildWaniKaniCacheStateErrorCode.failedToBuild:
                    default:
                        return withTrack(
                            error.msg ? t('info.error', { message: error.msg }) : t('info.errorNoMessage')
                        );
                }
            }
            case DictionaryBuildWaniKaniCacheStateType.start:
                return withTrack(t('settings.dictionaryBuildWaniKaniStarted'));
            case DictionaryBuildWaniKaniCacheStateType.progress: {
                const progress = state.body as DictionaryBuildWaniKaniCacheProgress;
                const rate = progress.current / (receivedAt - progress.buildTimestamp);
                const eta = rate ? Math.ceil((progress.total - progress.current) / rate) : 0;
                return withTrack(
                    `${progress.current.toLocaleString('en-US')} / ${t('settings.dictionaryBuildWaniKaniSubjects', { numSubjects: progress.total.toLocaleString('en-US') })} [ETA: ${localizedDate(receivedAt + eta)} (${humanReadableTime(eta)})]`
                );
            }
            case DictionaryBuildWaniKaniCacheStateType.stats: {
                const stats = state.body as DictionaryBuildWaniKaniCacheStats;
                const parts: string[] = [];
                if (stats.isTokensCleared) {
                    parts.push(t('settings.dictionaryBuildWaniKaniTrackCleared'));
                }
                if (stats.numFetchedAssignments !== undefined) {
                    parts.push(
                        t('settings.dictionaryBuildWaniKaniAssignments', {
                            numAssignments: stats.numFetchedAssignments.toLocaleString('en-US'),
                        })
                    );
                }
                if (stats.numFetchedSubjects !== undefined) {
                    parts.push(
                        t('settings.dictionaryBuildWaniKaniSubjects', {
                            numSubjects: stats.numFetchedSubjects.toLocaleString('en-US'),
                        })
                    );
                }
                if (stats.numImportedTokens !== undefined) {
                    parts.push(
                        t('settings.dictionaryBuildWaniKaniTokens', {
                            numTokens: stats.numImportedTokens.toLocaleString('en-US'),
                        })
                    );
                }
                const duration = Math.floor((receivedAt - stats.buildTimestamp) / 1000);
                if (duration > 0) parts.push(`[${duration.toLocaleString('en-US')}s]`);
                if (!parts.length) {
                    parts.push(t('settings.dictionaryBuildWaniKaniTrackNoChanges'));
                }
                return withTrack(parts.join(' | '));
            }
        }

        return '';
    };
    const messages: string[] = [];
    const trackStates = Array.from(buildWaniKaniCacheStates.entries()).sort(([lhs], [rhs]) => lhs - rhs);
    for (const [, state] of trackStates) {
        const trackMessage = formatTrackMessage(state);
        if (trackMessage) messages.push(trackMessage);
    }
    const msg = messages.join('\n');
    const severity = trackStates.some(([, state]) => state.state.type === DictionaryBuildWaniKaniCacheStateType.error)
        ? 'error'
        : 'info';

    return {
        severity,
        msg,
        setBuildWaniKaniCacheState,
    };
};
