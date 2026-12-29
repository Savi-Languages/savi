import { Anki, escapeAnkiDeckQuery, escapeAnkiQuery, NoteInfo } from '@/lib/anki';
import {
    DictionaryBuildAnkiCacheState,
    DictionaryBuildAnkiCacheStateType,
    DictionaryBuildAnkiCacheProgress,
    Progress,
} from '@/lib';
import { DictionaryTrack, isAnkiSource, TokenStatus } from '@/lib/settings';
import { mapAsync } from '@/lib/util';
import {
    _DictionaryDatabase,
    BUILD_MIN_EXPIRATION_MS,
    _buildIdHealthCheck,
    DictionaryAnkiCardKey,
    _DictionaryAnkiCardRecord,
    DictionaryMetaKey,
    TrackStateForDB,
    CardInfoForDB,
} from '@/lib/dictionary-db';

/**
 * If adding/removing fields here, add/remove the UI helperText in the settings tab
 */
export interface AnkiCacheSettingsDependencies {
    version?: number; // Bump to force a cache rebuild when needed
    ankiConnectUrl: string;
    dictionaryYomitanUrl: string;
    dictionaryYomitanParser: string;
    dictionaryYomitanScanLength: number;
    dictionaryAnkiDecks: string[];
    dictionaryAnkiWordFields: string[];
    dictionaryAnkiSentenceFields: string[];
    dictionaryAnkiMatureCutoff: number;
}

export type CardsForDB = Map<
    number,
    {
        noteId: number;
        fields: Map<string, string>;
        modifiedAt: number;
        statuses: Map<number, TokenStatus>;
        suspended: boolean;
        data: CardInfoForDB;
    }
>;

export type AnkiTrackStatesForDB = Map<number, TrackStateForDB>;

/**
 * primaryKeys() and keys() are faster than toArray(), we don't need all fields
 */
async function _getAnkiCardKeys(db: _DictionaryDatabase, profile: string): Promise<DictionaryAnkiCardKey[]> {
    return db.ankiCards.where('profile').equals(profile).primaryKeys();
}

async function _getAnkiCardsByNoteIdBulk(
    db: _DictionaryDatabase,
    profile: string,
    noteIds: number[]
): Promise<Map<number, _DictionaryAnkiCardRecord[]>> {
    if (!noteIds.length) return new Map();
    return db.ankiCards
        .where('[profile+noteId]')
        .anyOf(noteIds.map((noteId) => [profile, noteId]))
        .toArray()
        .then((ankiCards) => {
            if (!ankiCards.length) return new Map();
            const cardRecordsByNoteId = new Map<number, _DictionaryAnkiCardRecord[]>();
            for (const ankiCard of ankiCards) {
                const val = cardRecordsByNoteId.get(ankiCard.noteId);
                if (val) val.push(ankiCard);
                else cardRecordsByNoteId.set(ankiCard.noteId, [ankiCard]);
            }
            return cardRecordsByNoteId;
        });
}

/**
 * There are five scenarios where tokens/cards need to be deleted:
 * 1. The card was removed from Anki (handled by _syncTrackStatesWithAnki())
 * 2. The card deck was changed (handled by _syncTrackStatesWithAnki())
 * 3. The card field was removed/renamed (handled by _syncTrackStatesWithAnki())
 * 4. The card field value no longer produce the same tokens (handled by _saveTokensForDB())
 * 5. Based on track settings such as no Anki fields (handled by tracksToClear)
 */
export async function _deleteCardBulk(
    db: _DictionaryDatabase,
    profile: string,
    orphanedTrackCardIds: Map<number, number[]>,
    modifiedTokens: Set<string>
): Promise<void> {
    for (const [track, cardIds] of orphanedTrackCardIds.entries()) {
        if (!cardIds.length) orphanedTrackCardIds.delete(track);
    }
    if (!orphanedTrackCardIds.size) return;

    return db.transaction('rw', db.tokens, db.ankiCards, async () => {
        await mapAsync(Array.from(orphanedTrackCardIds.entries()), ([track, orphanedCardIds]) => {
            const cardIdsSet = new Set(orphanedCardIds);
            return Promise.all([
                db.tokens
                    .where('cardIds')
                    .anyOf(orphanedCardIds)
                    .distinct()
                    .filter((r) => r.track === track && r.profile === profile && isAnkiSource(r.source))
                    .modify((record, ref) => {
                        const remainingCardIds = record.cardIds.filter((id) => !cardIdsSet.has(id));
                        if (remainingCardIds.length === record.cardIds.length) return;

                        modifiedTokens.add(record.token);
                        for (const lemma of record.lemmas) modifiedTokens.add(lemma);

                        if (remainingCardIds.length) {
                            record.cardIds = remainingCardIds;
                        } else {
                            delete (ref as any).value;
                        }
                    }),
                db.ankiCards
                    .where('[cardId+track+profile]')
                    .anyOf(orphanedCardIds.map((cardId) => [cardId, track, profile]))
                    .delete(),
            ]);
        });
    });
}

export async function _orphanAllCardIds(
    db: _DictionaryDatabase,
    profile: string,
    tracks: number[]
): Promise<Map<number, number[]>> {
    if (!tracks.length) return new Map();
    const orphanedTrackCardIds = new Map<number, number[]>(tracks.map((track) => [track, []]));
    return _getAnkiCardKeys(db, profile).then((ankiCardKeys) => {
        for (const [cardId, track] of ankiCardKeys) {
            const arr = orphanedTrackCardIds.get(track);
            if (!arr) continue;
            arr.push(cardId);
        }
        return orphanedTrackCardIds;
    });
}

/**
 * Determine which Anki cards have been modified since the last sync.
 * @param profile The profile name.
 * @param trackStates The track states.
 * @param modifiedCards The map to populate with modified cards.
 * @param orphanedTrackCardIds The map to populate with orphaned card IDs.
 * @param anki The Anki instance.
 * @param buildId The build ID.
 * @param activeTracks The active tracks.
 * @param statusUpdates The status update callback.
 * @returns The number of modified cards.
 */
export async function _syncTrackStatesWithAnki(
    db: _DictionaryDatabase,
    profile: string,
    trackStates: AnkiTrackStatesForDB,
    modifiedCards: CardsForDB,
    orphanedTrackCardIds: Map<number, number[]>,
    anki: Anki,
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    statusUpdates: (state: DictionaryBuildAnkiCacheState) => void
): Promise<number> {
    const allDecksQuery = Array.from(trackStates.values()).some((ts) => !ts.dt.dictionaryAnkiDecks.length)
        ? ''
        : Array.from(new Set(Array.from(trackStates.values()).flatMap((ts) => ts.dt.dictionaryAnkiDecks)))
              .map((deck) => `"deck:${escapeAnkiDeckQuery(deck)}"`)
              .join(' OR ');
    const allFieldsQuery = Array.from(
        new Set(
            Array.from(trackStates.values()).flatMap((ts) => [
                ...ts.dt.dictionaryAnkiWordFields,
                ...ts.dt.dictionaryAnkiSentenceFields,
            ])
        )
    )
        .map((field) => `"${escapeAnkiQuery(field)}:_*"`)
        .join(' OR ');
    const query = allDecksQuery.length ? `(${allDecksQuery}) (${allFieldsQuery})` : `${allFieldsQuery}`;
    const noteIds = await anki.findNotes(query);
    if (!noteIds.length) {
        for (const [k, v] of (await _orphanAllCardIds(db, profile, Array.from(trackStates.keys()))).entries()) {
            orphanedTrackCardIds.set(k, v);
        }
        return new Set(Array.from(orphanedTrackCardIds.values()).flat()).size;
    }

    const notesInfo = await anki.notesInfo(noteIds);
    if (notesInfo.length !== noteIds.length) {
        throw new Error('Anki changed during cards record build, some notes info could not be retrieved.');
    }
    const notesModTime = notesInfo.reduce((acc, cur) => {
        acc.set(cur.noteId, cur.mod);
        return acc;
    }, new Map<number, number>()); // Edits to the fields are reflected in note mod time
    const allCardIds = notesInfo.flatMap((noteInfo) => noteInfo.cards);
    const cardsModTime = (await anki.cardsModTime(allCardIds)).reduce((acc, cur) => {
        acc.set(cur.cardId, cur.mod);
        return acc;
    }, new Map<number, number>()); // Reviews or suspension status are reflected in card mod time
    if (cardsModTime.size !== allCardIds.length) {
        throw new Error('Anki changed during cards record build, some cards mod time could not be retrieved.');
    }

    const existingAnkiNoteIdMap = await _getAnkiCardsByNoteIdBulk(db, profile, noteIds);
    const modifiedNotes: NoteInfo[] = [];
    const modifiedCardIdsSet = new Set<number>();
    for (const noteInfo of notesInfo) {
        const modifiedAt = Math.max(
            notesModTime.get(noteInfo.noteId)!,
            ...noteInfo.cards.map((cardId) => cardsModTime.get(cardId)!)
        );

        let modified = false;
        const existingAnkiCards = existingAnkiNoteIdMap.get(noteInfo.noteId);
        for (const [track, ts] of trackStates.entries()) {
            if (!_hasField(ts.dt, Object.keys(noteInfo.fields))) continue;
            const dbCards = existingAnkiCards?.filter((ankiCard) => ankiCard.track === track) ?? [];
            if (dbCards.some((a) => a.modifiedAt !== modifiedAt) || (!dbCards.length && noteInfo.cards.length)) {
                modified = true;
                break;
            }
        }
        if (!modified) continue;

        noteInfo.mod = modifiedAt;
        modifiedNotes.push(noteInfo);
        for (const cardId of noteInfo.cards) modifiedCardIdsSet.add(cardId);
    }

    const modifiedCardsDeck: Map<number, CardInfoForDB> = new Map();
    if (modifiedNotes.length) {
        const modifiedCardIds = Array.from(modifiedCardIdsSet);
        for (const cardInfo of await anki.cardsInfo(modifiedCardIds, async (progress) => {
            await _updateBuildAnkiCacheProgress(db, buildId, activeTracks, progress, [], statusUpdates, true);
        })) {
            modifiedCardsDeck.set(cardInfo.cardId, {
                deckName: cardInfo.deckName,
                modelName: cardInfo.modelName,
                due: cardInfo.due,
            }); // cardsInfo is much slower than notesInfo so we try to call it only if needed
        }
        const dts = Array.from(trackStates.values()).map((ts) => ts.dt);
        for (let i = modifiedNotes.length - 1; i >= 0; i--) {
            let modified = false;
            for (const dt of dts) {
                if (!modifiedNotes[i].cards.some((c) => _hasDeck(dt, modifiedCardsDeck.get(c)!.deckName))) continue;
                if (!_hasField(dt, Object.keys(modifiedNotes[i].fields))) continue;
                modified = true;
                break;
            }
            if (!modified) {
                for (const cardId of modifiedNotes[i].cards) modifiedCardIdsSet.delete(cardId);
                modifiedNotes.splice(i, 1);
            }
        }
    }

    if (modifiedNotes.length) {
        const modifiedCardIds = Array.from(modifiedCardIdsSet);
        const suspendedCards = new Set<number>();
        const areSuspended = await anki.areSuspended(modifiedCardIds);
        for (let i = 0; i < modifiedCardIds.length; i++) {
            if (areSuspended[i]) suspendedCards.add(modifiedCardIds[i]);
        }

        for (const modifiedNote of modifiedNotes) {
            const fields = new Map<string, string>();
            for (const [fieldName, { value }] of Object.entries(modifiedNote.fields)) {
                const trimmedValue = value.trim();
                if (!trimmedValue.length) continue;
                fields.set(fieldName, trimmedValue);
            }
            for (const cardId of modifiedNote.cards) {
                modifiedCards.set(cardId, {
                    noteId: modifiedNote.noteId,
                    fields,
                    modifiedAt: modifiedNote.mod,
                    statuses: new Map(),
                    suspended: suspendedCards.has(cardId),
                    data: modifiedCardsDeck.get(cardId)!,
                });
            }
        }
    }

    let numUpdatedCards = modifiedCardIdsSet.size;
    for (const track of trackStates.keys()) orphanedTrackCardIds.set(track, []);
    for (const [cardId, track] of await _getAnkiCardKeys(db, profile)) {
        const ts = trackStates.get(track);
        if (!ts) continue;
        if (!cardsModTime.has(cardId)) {
            orphanedTrackCardIds.get(track)!.push(cardId); // Card was removed from Anki
            numUpdatedCards += 1; // Only need to count these as modified cards are already counted
            continue;
        }
        if (!modifiedCardIdsSet.has(cardId)) continue; // Card unchanged
        const modifiedCard = modifiedCards.get(cardId)!;
        if (!_hasDeck(ts.dt, modifiedCard.data.deckName)) {
            orphanedTrackCardIds.get(track)!.push(cardId); // Card no longer in relevant deck
            continue;
        }
        if (_hasField(ts.dt, Array.from(modifiedCard.fields.keys()))) continue;
        orphanedTrackCardIds.get(track)!.push(cardId); // Card no longer has any relevant fields
    }

    return numUpdatedCards;
}

export function _hasDeck(dt: DictionaryTrack, cardDeck: string): boolean {
    if (!dt.dictionaryAnkiDecks.length) return true;
    return dt.dictionaryAnkiDecks.some((deck) => deck === cardDeck || cardDeck.startsWith(`${deck}::`));
}

function _hasField(dt: DictionaryTrack, fields: string[]): boolean {
    return fields.some(
        (field) => dt.dictionaryAnkiWordFields.includes(field) || dt.dictionaryAnkiSentenceFields.includes(field)
    );
}

export async function _buildAnkiCardStatuses(
    track: number,
    ts: TrackStateForDB,
    modifiedCards: CardsForDB,
    anki: Anki
): Promise<void> {
    if (!modifiedCards.size) return;
    const ankiFields = Array.from(new Set([...ts.dt.dictionaryAnkiWordFields, ...ts.dt.dictionaryAnkiSentenceFields]));
    if (!ankiFields.length) return;
    const decks = ts.dt.dictionaryAnkiDecks.map((deck) => `"deck:${escapeAnkiDeckQuery(deck)}"`).join(' OR ');
    const fields = ankiFields.map((field) => `"${escapeAnkiQuery(field)}:_*"`).join(' OR ');
    const query = decks.length ? `(${decks}) (${fields})` : fields;
    const matureCutoff = ts.dt.dictionaryAnkiMatureCutoff;
    const gradCutoff = Math.ceil(matureCutoff / 2);
    let numRemaining = Array.from(modifiedCards.values()).filter(
        (card) => _hasDeck(ts.dt, card.data.deckName) && _hasField(ts.dt, Array.from(card.fields.keys()))
    ).length;

    numRemaining = _processAnkiCardStatuses(
        track,
        await anki.findCards(`is:new (${query})`),
        modifiedCards,
        TokenStatus.UNKNOWN,
        numRemaining
    );
    if (numRemaining === 0) return;
    numRemaining = _processAnkiCardStatuses(
        track,
        await anki.findCards(`is:learn (${query})`),
        modifiedCards,
        TokenStatus.LEARNING,
        numRemaining
    );
    if (numRemaining === 0) return;

    // AnkiConnect doesn't expose Stability but we can retrieve it using search queries.
    // Stability is undefined for cards reviewed without FSRS so some cards may need to fallback to Interval.
    const props = ['prop:s', 'prop:ivl'];
    const startIndex = (await anki.findCards(`prop:s>=0 (${query})`)).length ? 0 : 1; // No cards are returned if FSRS is disabled
    for (let i = startIndex; i < props.length; i++) {
        const prop = props[i];
        numRemaining = _processAnkiCardStatuses(
            track,
            await anki.findCards(`-is:new -is:learn ${prop}<${gradCutoff} (${query})`),
            modifiedCards,
            TokenStatus.GRADUATED,
            numRemaining
        );
        if (numRemaining === 0) return;
        numRemaining = _processAnkiCardStatuses(
            track,
            await anki.findCards(`-is:new -is:learn ${prop}>=${gradCutoff} ${prop}<${matureCutoff} (${query})`),
            modifiedCards,
            TokenStatus.YOUNG,
            numRemaining
        );
        if (numRemaining === 0) return;
        numRemaining = _processAnkiCardStatuses(
            track,
            await anki.findCards(`-is:new -is:learn ${prop}>=${matureCutoff} (${query})`),
            modifiedCards,
            TokenStatus.MATURE,
            numRemaining
        );
        if (numRemaining === 0) return;
    }
    if (numRemaining !== 0) {
        throw new Error('Anki changed during status build, some cards statuses could not be determined.');
    }
}

function _processAnkiCardStatuses(
    track: number,
    cardIds: number[],
    modifiedCards: CardsForDB,
    status: TokenStatus,
    numRemaining: number
): number {
    for (const cardId of cardIds) {
        const updatedCard = modifiedCards.get(cardId);
        if (!updatedCard || updatedCard.statuses.has(track)) continue;
        updatedCard.statuses.set(track, status);
        if (--numRemaining === 0) break;
    }
    return numRemaining;
}

export async function _updateBuildAnkiCacheProgress(
    db: _DictionaryDatabase,
    buildId: string,
    activeTracks: DictionaryMetaKey[],
    progress: Progress,
    modifiedTokens: string[],
    statusUpdates: (state: DictionaryBuildAnkiCacheState) => void,
    forAnkiSync: boolean = false
): Promise<void> {
    const rate = progress.current / (Date.now() - progress.startedAt);
    const eta = rate ? Math.ceil((progress.total - progress.current) / rate) : 0;
    await db.transaction('rw', db.meta, async () => {
        await _buildIdHealthCheck(db, buildId, 'anki', activeTracks);
        const lastBuildExpiresAt = Date.now() + Math.max(eta, BUILD_MIN_EXPIRATION_MS);
        for (const key of activeTracks) {
            const trackMeta = await db.meta.get(key);
            if (!trackMeta) continue;
            await db.meta.update(key, {
                ankiMeta: {
                    ...trackMeta.ankiMeta,
                    lastBuildExpiresAt,
                },
            });
        }
    });
    statusUpdates({
        type: DictionaryBuildAnkiCacheStateType.progress,
        body: {
            current: progress.current,
            total: progress.total,
            buildTimestamp: progress.startedAt,
            modifiedTokens,
            forAnkiSync,
        } as DictionaryBuildAnkiCacheProgress,
    });
}
