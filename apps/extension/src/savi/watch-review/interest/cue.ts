import { cueBaseText } from '../../lookup/subtitle-text';

export interface Cue {
    text: string;
    start: number;
    end: number;
    track?: number;
}
export interface Sources {
    video: HTMLMediaElement;
    subtitles(): readonly Cue[];
    metadata(): { episodeId?: string; title: string; show?: string };
    send(message: unknown): Promise<any>;
    studyOpen?(): boolean;
    replay?(startMs: number): Promise<void>;
    seek?(seconds: number): void;
    play?(): void;
    onModeChange?(mode: string, hideText: boolean): void;
}
const normalize = (text: string) => text.replace(/\s+/g, '');
export const CONTROL_IDLE_MS = 2500;
/** Only primary subtitles active at this time are candidates. */
export function activePrimaryCues<T extends Cue>(cues: readonly T[], timeMs: number) {
    return cues.filter((c) => (c.track ?? 0) === 0 && c.start <= timeMs && timeMs < c.end);
}

export function matchingCues<T extends Cue>(cues: readonly T[], text: string | undefined, timeMs: number) {
    const active = activePrimaryCues(cues, timeMs);
    if (text === undefined) return active;
    const base = normalize(text);
    return base ? active.filter((c) => normalize(cueBaseText(c.text)) === base) : [];
}

/** Two simultaneous lines can have the same base but different pronunciations.
 * Without a unique occurrence we cannot safely bind a study or save action. */
export function interestCue(cues: readonly Cue[], text: string | undefined, timeMs: number): Cue | undefined {
    const matches = matchingCues(cues, text, timeMs);
    return matches.length === 1 ? matches[0] : undefined;
}
