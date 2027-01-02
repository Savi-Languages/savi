import { sentenceWindow } from '@savi/shared/sentence-playback';

interface Cue {
    start: number;
    end: number;
    track?: number;
}

// Only silence on the same track is available for padding. A translation can
// start earlier, and overlapping captions must never shorten the spoken line.
export function subtitleEnd(cue: Cue, duration: number, nearby: readonly Cue[]) {
    let end = sentenceWindow(cue.start, cue.end, duration).endMs;
    if (end <= cue.end) return end;
    for (const other of nearby) {
        if (other.start <= cue.start || other.start >= end || other.end <= other.start) continue;
        if ((other.track ?? 0) !== (cue.track ?? 0)) continue;
        if (other.start <= cue.end) return cue.end;
        end = other.start;
    }
    return end;
}
