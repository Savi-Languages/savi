import {
    type AnkiMetaBuildChanges,
    type AnkiMeta,
    type WaniKaniMetaBuildChanges,
    type WaniKaniMeta,
    type DictionaryMetaRecord,
    type DictionaryBuildIdSlot,
    type DictionaryMetaKey,
    DictionaryDatabase,
    BUILD_MIN_EXPIRATION_MS,
} from './schema';

function newAnkiMeta(changes: AnkiMetaBuildChanges = {}): AnkiMeta {
    return {
        lastBuildStartedAt: 0,
        lastBuildExpiresAt: 0,
        buildId: null,
        settings: null,
        ...changes,
    };
}

export function _newWaniKaniMeta(changes: WaniKaniMetaBuildChanges = {}): WaniKaniMeta {
    return {
        lastBuildStartedAt: 0,
        lastBuildExpiresAt: 0,
        buildId: null,
        settings: null,
        dataUpdatedAt: {},
        spacedRepetitionSystems: [],
        ...changes,
    };
}

function buildMeta(trackMeta: DictionaryMetaRecord, buildIdSlot: DictionaryBuildIdSlot): AnkiMeta | WaniKaniMeta {
    return buildIdSlot === 'waniKani' ? trackMeta.waniKaniMeta : trackMeta.ankiMeta;
}

function buildId(trackMeta: DictionaryMetaRecord, buildIdSlot: DictionaryBuildIdSlot): string | null | undefined {
    return buildMeta(trackMeta, buildIdSlot).buildId;
}

export function _buildIdExpiration(trackMeta: DictionaryMetaRecord, buildIdSlot: DictionaryBuildIdSlot): number {
    return buildMeta(trackMeta, buildIdSlot).lastBuildExpiresAt;
}

function buildIdLabel(buildIdSlot: DictionaryBuildIdSlot): string {
    return buildIdSlot === 'waniKani' ? 'WaniKani buildId' : 'Anki buildId';
}

function setBuildIdChanges(
    trackMeta: DictionaryMetaRecord,
    buildIdSlot: DictionaryBuildIdSlot,
    nextBuildId: string,
    buildTs: number,
    initialExpiration: number
): Partial<DictionaryMetaRecord> {
    const meta = buildMeta(trackMeta, buildIdSlot);
    if (buildIdSlot === 'waniKani') {
        return {
            waniKaniMeta: {
                ...meta,
                lastBuildStartedAt: buildTs,
                lastBuildExpiresAt: initialExpiration,
                buildId: nextBuildId,
            } as WaniKaniMeta,
        };
    }
    return {
        ankiMeta: {
            ...meta,
            lastBuildStartedAt: buildTs,
            lastBuildExpiresAt: initialExpiration,
            buildId: nextBuildId,
        },
    };
}

function newBuildMetaRecord(
    key: DictionaryMetaKey,
    buildIdSlot: DictionaryBuildIdSlot,
    nextBuildId: string,
    buildTs: number,
    initialExpiration: number
): DictionaryMetaRecord {
    return {
        profile: key[0],
        track: key[1],
        ankiMeta: newAnkiMeta(
            buildIdSlot === 'anki'
                ? {
                      lastBuildStartedAt: buildTs,
                      lastBuildExpiresAt: initialExpiration,
                      buildId: nextBuildId,
                  }
                : undefined
        ),
        waniKaniMeta: _newWaniKaniMeta(
            buildIdSlot === 'waniKani'
                ? {
                      lastBuildStartedAt: buildTs,
                      lastBuildExpiresAt: initialExpiration,
                      buildId: nextBuildId,
                  }
                : undefined
        ),
    };
}

export async function _ensureBuildId(
    db: DictionaryDatabase,
    key: DictionaryMetaKey,
    nextBuildId: string,
    buildIdSlot: DictionaryBuildIdSlot,
    options: { mode: 'claim'; buildTs: number } | { mode: 'verify' }
): Promise<boolean> {
    return db.transaction('rw', db.meta, async () => {
        const trackMeta = await db.meta.where('[profile+track]').equals(key).first();
        if (options.mode === 'verify') return (trackMeta && buildId(trackMeta, buildIdSlot)) === nextBuildId;
        const { buildTs } = options;
        const initialExpiration = buildTs + BUILD_MIN_EXPIRATION_MS;

        if (!trackMeta) {
            await db.meta.add(newBuildMetaRecord(key, buildIdSlot, nextBuildId, buildTs, initialExpiration));
            return true;
        }

        const existingBuildId = buildId(trackMeta, buildIdSlot);
        if (existingBuildId && existingBuildId !== nextBuildId) {
            const existingBuildExpiration = _buildIdExpiration(trackMeta, buildIdSlot);
            if (buildTs < existingBuildExpiration) return false;
            console.warn(
                `Stale ${buildIdLabel(buildIdSlot)} ${existingBuildId} which expired at ${new Date(existingBuildExpiration).toISOString()} detected for track ${key[1] + 1}, ignoring.`
            );
        }

        await db.meta.update(key, setBuildIdChanges(trackMeta, buildIdSlot, nextBuildId, buildTs, initialExpiration));
        return true;
    });
}

export async function _buildIdHealthCheck(
    db: DictionaryDatabase,
    nextBuildId: string,
    buildIdSlot: DictionaryBuildIdSlot,
    activeTracks: DictionaryMetaKey[]
): Promise<void> {
    for (const metaKey of activeTracks) {
        if (await _ensureBuildId(db, metaKey, nextBuildId, buildIdSlot, { mode: 'verify' })) continue;
        throw new Error(`${buildIdLabel(buildIdSlot)} was corrupted for track ${metaKey[1] + 1}`);
    }
}

async function clearBuildId(
    db: DictionaryDatabase,
    key: DictionaryMetaKey,
    nextBuildId: string,
    buildIdSlot: DictionaryBuildIdSlot
): Promise<void> {
    return db.transaction('rw', db.meta, async () => {
        const trackMeta = await db.meta.where('[profile+track]').equals(key).first();
        if (!trackMeta || buildId(trackMeta, buildIdSlot) !== nextBuildId) return;
        if (buildIdSlot === 'waniKani') {
            await db.meta.update(key, {
                waniKaniMeta: {
                    ...trackMeta.waniKaniMeta,
                    buildId: null,
                },
            });
        } else {
            await db.meta.update(key, {
                ankiMeta: {
                    ...trackMeta.ankiMeta,
                    buildId: null,
                },
            });
        }
    });
}

export async function _clearBuildIds(
    db: DictionaryDatabase,
    activeTracks: DictionaryMetaKey[],
    nextBuildId: string,
    buildIdSlot: DictionaryBuildIdSlot
): Promise<void> {
    for (const key of activeTracks) {
        try {
            await clearBuildId(db, key, nextBuildId, buildIdSlot);
        } catch (e) {
            console.error(`Error clearing ${buildIdLabel(buildIdSlot)} for track ${key[1] + 1}: ${e}`);
        }
    }
}
