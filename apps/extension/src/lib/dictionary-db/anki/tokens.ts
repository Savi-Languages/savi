import {
    DictionaryBuildAnkiCacheState,
    DictionaryBuildAnkiCacheStateError as DictionaryBuildAnkiCacheError,
    DictionaryBuildAnkiCacheStateErrorCode,
    DictionaryBuildAnkiCacheStateType,
    DictionaryBuildAnkiCacheStats,
    Progress,
} from '@/lib';
import { DictionaryTokenSource, isAnkiSource, TokenState } from '@/lib/settings';
import { HAS_LETTER_REGEX, inBatches } from '@/lib/util';
import {
    _DictionaryDatabase,
    _buildIdHealthCheck,
    _clearBuildIds,
    _DictionaryAnkiCardRecord,
    DictionaryMetaKey,
    DictionaryTokenRecord,
    _gatherModifiedTokens,
    _getFromSourceBulk,
    _saveRecordBulk,
    TrackStateForDB,
} from '@/lib/dictionary-db';
import { type CardsForDB, _deleteCardBulk, _hasDeck, _updateBuildAnkiCacheProgress } from './cards';

export async function _processTracks(
    db: _DictionaryDatabase,
    profile: string,
    buildId: string,
    trackStates: Map<number, TrackStateForDB>,
    modifiedCards: CardsForDB,
    orphanedTrackCardIds: Map<number, number[]>,
    tracksToClear: number[],
    numCardsFromOrphanedTracks: number,
    modifiedTokens: Set<string>,
    activeTracks: DictionaryMetaKey[],
    numUpdatedCards: number,
    buildTs: number,
    statusUpdates: (state: DictionaryBuildAnkiCacheState) => void
): Promise<void> {
    let error: any;
    const progress: Progress = {
        current: 0,
        total: modifiedCards.size,
        startedAt: Date.now(),
    };
    try {
        await db.transaction('rw', db.meta, db.tokens, db.ankiCards, async () => {
            await _buildIdHealthCheck(db, buildId, 'anki', activeTracks);
            await _deleteCardBulk(db, profile, orphanedTrackCardIds, modifiedTokens);
        });

        // Cannot perform this in the transaction above as there are external async calls in here
        await _buildTokensForTracks(
            db,
            profile,
            trackStates,
            modifiedCards,
            buildId,
            activeTracks,
            progress,
            statusUpdates
        );
    } catch (e) {
        error = e;
        console.error(e);
    } finally {
        await _clearBuildIds(db, activeTracks, buildId, 'anki');
        if (modifiedTokens.size || numUpdatedCards || numCardsFromOrphanedTracks || error) {
            try {
                await _gatherModifiedTokens(db, profile, modifiedTokens); // Delay publishing deleted modified tokens so tokens aren't flashed uncollected during build
            } catch (e) {
                console.error(e);
                if (!error) error = e;
            }
        }

        if (error) {
            statusUpdates({
                type: DictionaryBuildAnkiCacheStateType.error,
                body: {
                    msg: error instanceof Error ? error.message : String(error),
                    code: DictionaryBuildAnkiCacheStateErrorCode.failedToBuild,
                    modifiedTokens: Array.from(modifiedTokens),
                } as DictionaryBuildAnkiCacheError,
            });
        } else {
            statusUpdates({
                type: DictionaryBuildAnkiCacheStateType.stats,
                body: {
                    buildTimestamp: buildTs,
                    tracksToBuild: Array.from(trackStates.keys()),
                    modifiedCards: numUpdatedCards,
                    orphanedCards: numCardsFromOrphanedTracks,
                    tracksToClear: tracksToClear,
                    modifiedTokens: Array.from(modifiedTokens),
                } as DictionaryBuildAnkiCacheStats,
            });
        }
    }
}

async function _buildTokensForTracks(
    db: _DictionaryDatabase,
    profile: string,
    trackStates: Map<number, TrackStateForDB>,
    modifiedCards: CardsForDB,
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    progress: Progress,
    statusUpdates: (state: DictionaryBuildAnkiCacheState) => void
): Promise<void> {
    if (!modifiedCards.size) return;
    const ankiTokenStatus = null; // Calculate when getting due to certain settings (e.g. dictionaryAnkiMatureCutoff dictionaryAnkiTreatSuspended)

    await inBatches(
        Array.from(modifiedCards.entries()),
        async (b) => {
            const modifiedCardsBatch: CardsForDB = new Map();
            for (const [cardId, card] of b) modifiedCardsBatch.set(cardId, card);

            for (const ts of trackStates.values()) {
                const texts: string[] = [];
                const ankiFields = new Set([...ts.dt.dictionaryAnkiWordFields, ...ts.dt.dictionaryAnkiSentenceFields]);
                for (const card of modifiedCardsBatch.values()) {
                    if (!_hasDeck(ts.dt, card.data.deckName)) continue;
                    for (const ankiField of ankiFields) {
                        const field = card.fields.get(ankiField);
                        if (field) texts.push(field);
                    }
                }
                await ts.yomitan.tokenizeBulk(texts);
            }

            const partialTokenRecordsByTrack = new Map<
                number,
                Map<DictionaryTokenSource, Map<string, { lemmas: string[]; cardIds: Set<number> }>>
            >();
            const ankiFieldsMap = new Map<number, Map<DictionaryTokenSource, string[]>>();
            for (const [track, ts] of trackStates.entries()) {
                partialTokenRecordsByTrack.set(
                    track,
                    new Map([
                        [DictionaryTokenSource.ANKI_WORD, new Map()],
                        [DictionaryTokenSource.ANKI_SENTENCE, new Map()],
                    ])
                );
                ankiFieldsMap.set(
                    track,
                    new Map([
                        [DictionaryTokenSource.ANKI_WORD, ts.dt.dictionaryAnkiWordFields],
                        [DictionaryTokenSource.ANKI_SENTENCE, ts.dt.dictionaryAnkiSentenceFields],
                    ])
                );
            }
            for (const [track, ts] of trackStates.entries()) {
                const sourceTokensMap = partialTokenRecordsByTrack.get(track)!;
                const sourceAnkiFieldsMap = ankiFieldsMap.get(track)!;
                for (const [cardId, card] of modifiedCardsBatch.entries()) {
                    if (!_hasDeck(ts.dt, card.data.deckName)) continue;
                    for (const [source, ankiFields] of sourceAnkiFieldsMap.entries()) {
                        for (const ankiField of ankiFields) {
                            const tokenCardsMap = sourceTokensMap.get(source)!;
                            const field = card.fields.get(ankiField);
                            if (!field) continue;
                            const tokenizeRes = await ts.yomitan.tokenize(field);
                            ts.yomitan.verifyTokenizeResult(field, tokenizeRes);
                            for (const tokenParts of tokenizeRes) {
                                const trimmedToken = tokenParts
                                    .map((p) => p.text)
                                    .join('')
                                    .trim();
                                if (!HAS_LETTER_REGEX.test(trimmedToken)) continue;
                                let val = tokenCardsMap.get(trimmedToken);
                                if (!val) {
                                    const lemmas = (await ts.yomitan.lemmatize(trimmedToken))!;
                                    if (!lemmas.length) continue; // Not a valid dictionary entry
                                    val = { lemmas, cardIds: new Set<number>() };
                                    tokenCardsMap.set(trimmedToken, val);
                                }
                                val.cardIds.add(cardId);
                            }
                        }
                    }
                }
                ts.yomitan.resetCache();
            }

            const records: DictionaryTokenRecord[] = [];
            const ankiCards: _DictionaryAnkiCardRecord[] = [];
            for (const track of trackStates.keys()) {
                for (const [source, tokenCardsMap] of partialTokenRecordsByTrack.get(track)!.entries()) {
                    const tokenRecordMap = await _getFromSourceBulk(
                        db,
                        profile,
                        track,
                        source,
                        Array.from(tokenCardsMap.keys())
                    );
                    for (const [token, val] of tokenCardsMap.entries()) {
                        const existingRecord = tokenRecordMap.get(token); // Merge with existing record
                        const states: TokenState[] = [];
                        if (existingRecord) {
                            for (const cardId of existingRecord.cardIds) {
                                if (!modifiedCardsBatch.has(cardId)) val.cardIds.add(cardId); // If card was updated, it may no longer apply to this token. Should already be in cardIds if it's still valid.
                            }
                            for (const state of existingRecord.states) {
                                if (!states.includes(state)) states.push(state);
                            }
                        }
                        records.push({
                            profile,
                            track,
                            source,
                            token,
                            status: ankiTokenStatus,
                            lemmas: val.lemmas,
                            states,
                            cardIds: Array.from(val.cardIds).sort((lhs, rhs) => lhs - rhs),
                        });
                    }
                }
                for (const [cardId, updatedCard] of modifiedCardsBatch.entries()) {
                    const status = updatedCard.statuses.get(track);
                    if (status === undefined) continue; // Card has no relevant deck/fields for this track
                    ankiCards.push({
                        profile,
                        track,
                        cardId: cardId,
                        noteId: updatedCard.noteId,
                        modifiedAt: updatedCard.modifiedAt,
                        status,
                        suspended: updatedCard.suspended,
                        data: updatedCard.data,
                    });
                }
            }

            const modifiedTokens: Set<string> = new Set();
            await db.transaction('rw', db.meta, db.tokens, db.ankiCards, async () => {
                await _buildIdHealthCheck(db, buildId, 'anki', activeTracks);
                await _saveTokensForDB(
                    db,
                    profile,
                    trackStates,
                    records,
                    ankiCards,
                    modifiedCardsBatch,
                    partialTokenRecordsByTrack,
                    modifiedTokens
                );
                await _gatherModifiedTokens(db, profile, modifiedTokens);
            });

            progress.current += modifiedCardsBatch.size;
            await _updateBuildAnkiCacheProgress(
                db,
                buildId,
                activeTracks,
                progress,
                Array.from(modifiedTokens),
                statusUpdates
            );
        },
        { batchSize: 100 } // Batch for memory usage and yomitan cache size
    );
}

async function _saveTokensForDB(
    db: _DictionaryDatabase,
    profile: string,
    trackStates: Map<number, TrackStateForDB>,
    records: DictionaryTokenRecord[],
    ankiCards: _DictionaryAnkiCardRecord[],
    modifiedCardsBatch: CardsForDB,
    partialTokenRecordsByTrack: Map<
        number,
        Map<DictionaryTokenSource, Map<string, { lemmas: string[]; cardIds: Set<number> }>>
    >,
    modifiedTokens: Set<string>
): Promise<void> {
    for (const record of records) {
        modifiedTokens.add(record.token);
        for (const lemma of record.lemmas) modifiedTokens.add(lemma);
    }
    return db.transaction('rw', db.tokens, db.ankiCards, async () => {
        await Promise.all([_saveRecordBulk(db, records), db.ankiCards.bulkPut(ankiCards)]);
        await db.tokens
            .where('cardIds')
            .anyOf(Array.from(modifiedCardsBatch.keys()))
            .distinct()
            .filter((r) => trackStates.has(r.track) && r.profile === profile && isAnkiSource(r.source))
            .modify((record, ref) => {
                // We want tokens that were not updated but refers to updated cards (e.g. field value changed, different tokens)
                if (partialTokenRecordsByTrack.get(record.track)!.get(record.source)!.has(record.token)) return;
                const validCardIds = record.cardIds.filter((id) => !modifiedCardsBatch.has(id));
                if (validCardIds.length === record.cardIds.length) return;

                modifiedTokens.add(record.token);
                for (const lemma of record.lemmas) modifiedTokens.add(lemma);
                if (validCardIds.length) {
                    record.cardIds = validCardIds;
                } else {
                    delete (ref as any).value;
                }
            });
    });
}
