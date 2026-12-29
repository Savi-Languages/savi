import { ApplyStrategy, TokenState, TokenStatus } from '@/lib/settings';
import { WaniKaniSpacedRepetitionSystem } from '@/lib/wanikani';
import { DictionaryDatabase } from './schema';

export async function _gatherModifiedTokens(
    db: DictionaryDatabase,
    profile: string,
    modifiedTokens: Set<string>
): Promise<void> {
    if (!modifiedTokens.size) return;
    return db.tokens
        .where('lemmas')
        .anyOfIgnoreCase(Array.from(modifiedTokens))
        .distinct()
        .filter((r) => r.profile === profile)
        .toArray()
        .then((records) => {
            for (const record of records) {
                modifiedTokens.add(record.token);
                for (const lemma of record.lemmas) modifiedTokens.add(lemma);
            }
        });
}

export async function _gatherModifiedTokensForTrack(
    db: DictionaryDatabase,
    profile: string,
    track: number,
    modifiedTokens: Set<string>
): Promise<void> {
    if (!modifiedTokens.size) return;
    return db.tokens
        .where('lemmas')
        .anyOfIgnoreCase(Array.from(modifiedTokens))
        .distinct()
        .filter((r) => r.profile === profile && r.track === track)
        .toArray()
        .then((records) => {
            for (const record of records) {
                modifiedTokens.add(record.token);
                for (const lemma of record.lemmas) modifiedTokens.add(lemma);
            }
        });
}

export function _applyStrategyToStates(
    currentStates: TokenState[],
    nextStates: TokenState[],
    applyStates: ApplyStrategy
) {
    const currentStateSet = new Set(currentStates);
    switch (applyStates) {
        case ApplyStrategy.ADD:
            return Array.from(new Set([...currentStates, ...nextStates])).sort((lhs, rhs) => lhs - rhs);
        case ApplyStrategy.REMOVE:
            return currentStates.filter((state) => !nextStates.includes(state));
        case ApplyStrategy.REPLACE:
            return [...nextStates].sort((lhs, rhs) => lhs - rhs);
        case ApplyStrategy.TOGGLE:
            for (const state of nextStates) {
                if (currentStateSet.has(state)) {
                    currentStateSet.delete(state);
                } else {
                    currentStateSet.add(state);
                }
            }
            return Array.from(currentStateSet).sort((lhs, rhs) => lhs - rhs);
        default:
            throw new Error(`Unsupported applyStates value: "${applyStates}"`);
    }
}

export function _waniKaniStatusFromSrsStage(
    srsStage: number,
    spacedRepetitionSystem: WaniKaniSpacedRepetitionSystem
): TokenStatus {
    const stagePositions = spacedRepetitionSystem.data;
    const youngStagePosition =
        stagePositions.passing_stage_position +
        Math.ceil((stagePositions.burning_stage_position - stagePositions.passing_stage_position) / 2);

    if (srsStage >= stagePositions.burning_stage_position) return TokenStatus.MATURE;
    if (srsStage >= youngStagePosition) return TokenStatus.YOUNG;
    if (srsStage >= stagePositions.passing_stage_position) return TokenStatus.GRADUATED;
    if (srsStage >= stagePositions.starting_stage_position) return TokenStatus.LEARNING;
    return TokenStatus.UNKNOWN;
}
