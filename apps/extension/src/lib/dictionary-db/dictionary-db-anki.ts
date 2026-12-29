import { Anki } from '@/lib/anki';
import {
    DictionaryBuildAnkiCacheStart,
    DictionaryBuildAnkiCacheState,
    DictionaryBuildAnkiCacheStateError as DictionaryBuildAnkiCacheError,
    DictionaryBuildAnkiCacheStateErrorCode,
    DictionaryBuildAnkiCacheStateType,
    DictionaryBuildAnkiCacheStats,
} from '@/lib';
import { AsbplayerSettings, dictionaryStatusCollectionEnabled } from '@/lib/settings';
import { Yomitan } from '@/lib/yomitan/yomitan';
import { v4 as uuidv4 } from 'uuid';
import {
    _DictionaryDatabase,
    _buildIdHealthCheck,
    _clearBuildIds,
    DictionaryMetaKey,
    _ensureBuildId,
    _gatherModifiedTokens,
} from '@/lib/dictionary-db';
import {
    type AnkiTrackStatesForDB,
    type AnkiCacheSettingsDependencies,
    _orphanAllCardIds,
    _deleteCardBulk,
    type CardsForDB,
    _syncTrackStatesWithAnki,
    _buildAnkiCardStatuses,
} from './anki/cards';
import { _processTracks } from './anki/tokens';

export async function buildAnkiCachePipeline(
    db: _DictionaryDatabase,
    profile: string,
    settings: AsbplayerSettings,
    statusUpdates: (state: DictionaryBuildAnkiCacheState) => void
): Promise<void> {
    const modifiedTokens = new Set<string>();

    const anki = new Anki(settings);
    try {
        const permission = (await anki.requestPermission()).permission;
        if (permission !== 'granted') throw new Error(`permission ${permission}`);
    } catch (e) {
        console.error(e);
        statusUpdates({
            type: DictionaryBuildAnkiCacheStateType.error,
            body: {
                code: DictionaryBuildAnkiCacheStateErrorCode.noAnki,
                msg: e instanceof Error ? e.message : String(e),
                modifiedTokens: Array.from(modifiedTokens),
            } as DictionaryBuildAnkiCacheError,
        });
        return;
    }

    const buildId = uuidv4();
    const buildTs = Date.now();
    const activeTracks: DictionaryMetaKey[] = [];
    let shouldClearBuildIds = true;
    statusUpdates({
        type: DictionaryBuildAnkiCacheStateType.start,
        body: {
            buildTimestamp: buildTs,
        } as DictionaryBuildAnkiCacheStart,
    });

    try {
        const trackStates: AnkiTrackStatesForDB = new Map();
        const settingsToUpdate: { key: DictionaryMetaKey; settings: string }[] = [];
        const tracksToClear: number[] = [];
        for (const [track, dt] of settings.dictionaryTracks.entries()) {
            const key: DictionaryMetaKey = [profile, track];
            let prevSettings: string | null = null;
            const existingBuild = await db.transaction('rw', db.meta, async () => {
                if (await _ensureBuildId(db, key, buildId, 'anki', { mode: 'claim', buildTs })) {
                    prevSettings = (await db.meta.get(key))!.ankiMeta.settings;
                    return;
                }
                return db.meta.where('[profile+track]').equals(key).first();
            });
            if (existingBuild !== undefined) {
                console.error(`Build already in progress - expires at ${existingBuild.ankiMeta.lastBuildExpiresAt}`);
                statusUpdates({
                    type: DictionaryBuildAnkiCacheStateType.error,
                    body: {
                        code: DictionaryBuildAnkiCacheStateErrorCode.concurrentBuild,
                        modifiedTokens: Array.from(modifiedTokens),
                        data: {
                            expiration: existingBuild.ankiMeta.lastBuildExpiresAt,
                        },
                    } as DictionaryBuildAnkiCacheError,
                });
                return; // Since we set the buildId for all tracks regardless of enabled status, concurrent builds are prevented
            }
            activeTracks.push(key);

            if (!dictionaryStatusCollectionEnabled(dt, { includeStates: false })) continue; // Keep cache but don't update it TODO: Clear tracks that have been disabled for a while from db?
            if (!dt.dictionaryAnkiWordFields.length && !dt.dictionaryAnkiSentenceFields.length) {
                tracksToClear.push(track); // Explicitly clear tracks with no Anki fields
                continue;
            }
            const yomitan = new Yomitan(dt);
            try {
                await yomitan.version();
            } catch (e) {
                console.error(e);
                statusUpdates({
                    type: DictionaryBuildAnkiCacheStateType.error,
                    body: {
                        code: DictionaryBuildAnkiCacheStateErrorCode.noYomitan,
                        msg: e instanceof Error ? e.message : String(e),
                        data: { track },
                        modifiedTokens: Array.from(modifiedTokens),
                    } as DictionaryBuildAnkiCacheError,
                });
                return;
            }
            trackStates.set(track, { dt, yomitan });

            const currSettings: AnkiCacheSettingsDependencies = {
                ankiConnectUrl: settings.ankiConnectUrl,
                dictionaryYomitanUrl: dt.dictionaryYomitanUrl,
                dictionaryYomitanParser: dt.dictionaryYomitanParser,
                dictionaryYomitanScanLength: dt.dictionaryYomitanScanLength,
                dictionaryAnkiDecks: dt.dictionaryAnkiDecks,
                dictionaryAnkiWordFields: dt.dictionaryAnkiWordFields,
                dictionaryAnkiSentenceFields: dt.dictionaryAnkiSentenceFields,
                dictionaryAnkiMatureCutoff: dt.dictionaryAnkiMatureCutoff,
            };
            const currSettingsStr = JSON.stringify(currSettings);
            if (currSettingsStr === prevSettings) continue;
            settingsToUpdate.push({ key, settings: currSettingsStr });
            tracksToClear.push(track); // Clear track if settings have changed
        }

        let numCardsFromOrphanedTracks = 0;
        if (tracksToClear.length) {
            const orphanedTrackCardIds = await _orphanAllCardIds(db, profile, tracksToClear);
            numCardsFromOrphanedTracks = Array.from(orphanedTrackCardIds.values()).reduce((a, b) => a + b.length, 0);
            await db.transaction('rw', db.tokens, db.ankiCards, db.meta, async () => {
                await _buildIdHealthCheck(db, buildId, 'anki', activeTracks);
                await _deleteCardBulk(db, profile, orphanedTrackCardIds, modifiedTokens);
                await _gatherModifiedTokens(db, profile, modifiedTokens);
                for (const { key, settings } of settingsToUpdate) {
                    const trackMeta = await db.meta.get(key);
                    if (!trackMeta) continue;
                    await db.meta.update(key, {
                        ankiMeta: {
                            ...trackMeta.ankiMeta,
                            settings,
                        },
                    });
                }
            });
            if (!trackStates.size) {
                statusUpdates({
                    type: DictionaryBuildAnkiCacheStateType.stats,
                    body: {
                        buildTimestamp: buildTs,
                        tracksToClear,
                        orphanedCards: numCardsFromOrphanedTracks,
                        modifiedTokens: Array.from(modifiedTokens),
                    } as DictionaryBuildAnkiCacheStats,
                });
                return;
            }
        } else if (!trackStates.size) {
            statusUpdates({
                type: DictionaryBuildAnkiCacheStateType.stats,
                body: {
                    buildTimestamp: buildTs,
                    modifiedTokens: Array.from(modifiedTokens),
                } as DictionaryBuildAnkiCacheStats,
            });
            return;
        }

        const modifiedCards: CardsForDB = new Map();
        const orphanedTrackCardIds: Map<number, number[]> = new Map();
        let numUpdatedCards = 0;
        try {
            numUpdatedCards = await _syncTrackStatesWithAnki(
                db,
                profile,
                trackStates,
                modifiedCards,
                orphanedTrackCardIds,
                anki,
                buildId,
                activeTracks,
                statusUpdates
            );
            for (const [track, ts] of trackStates.entries()) {
                await _buildAnkiCardStatuses(track, ts, modifiedCards, anki);
            }
        } catch (e) {
            console.error(e);
            statusUpdates({
                type: DictionaryBuildAnkiCacheStateType.error,
                body: {
                    msg: e instanceof Error ? e.message : String(e),
                    code: DictionaryBuildAnkiCacheStateErrorCode.failedToSyncTrackStates,
                    modifiedTokens: Array.from(modifiedTokens),
                } as DictionaryBuildAnkiCacheError,
            });
            return;
        }

        // Usually less than 5s to this point, building the tokens may take a while and is unlikely to fail
        void _processTracks(
            db,
            profile,
            buildId,
            trackStates,
            modifiedCards,
            orphanedTrackCardIds,
            tracksToClear,
            numCardsFromOrphanedTracks,
            modifiedTokens,
            activeTracks,
            numUpdatedCards,
            buildTs,
            statusUpdates
        );
        shouldClearBuildIds = false;
        statusUpdates({
            type: DictionaryBuildAnkiCacheStateType.stats,
            body: {
                buildTimestamp: buildTs,
                tracksToBuild: Array.from(trackStates.keys()),
                modifiedCards: numUpdatedCards,
                modifiedTokens: [], // Delay publishing deleted modified tokens so tokens aren't flashed uncollected during build
            } as DictionaryBuildAnkiCacheStats,
        });
    } catch (e) {
        console.error(e);
        statusUpdates({
            type: DictionaryBuildAnkiCacheStateType.error,
            body: {
                msg: e instanceof Error ? e.message : String(e),
                code: DictionaryBuildAnkiCacheStateErrorCode.failedToBuild,
                modifiedTokens: Array.from(modifiedTokens),
            } as DictionaryBuildAnkiCacheError,
        });
    } finally {
        if (shouldClearBuildIds) await _clearBuildIds(db, activeTracks, buildId, 'anki'); // Otherwise let _processTracks() clear the build IDs when it's done
    }
}
