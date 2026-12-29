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
const normalize = (text: string) =>
    text
        .replace(/<[^>]*>/g, '')
        .replace(/\s+/g, '')
        .trim();
export const CONTROL_IDLE_MS = 2500;
/** Only exact, current primary subtitle cues qualify; overlay notifications don't. */
export function interestCue(cues: readonly Cue[], text: string, timeMs: number): Cue | undefined {
    return cues.find(
        (c) => (c.track ?? 0) === 0 && c.start <= timeMs && timeMs < c.end && normalize(c.text) === normalize(text)
    );
}
