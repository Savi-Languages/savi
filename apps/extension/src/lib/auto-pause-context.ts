import { sentenceEndPaddingMs, sentenceStart } from '@savi/shared/sentence-playback';
import { SubtitleModel } from './model';
import { subtitleEnd } from './subtitle-playback';

function sameCue(first: SubtitleModel, second: SubtitleModel) {
    return first.start === second.start && first.end === second.end && first.track === second.track;
}

export default class AutoPauseContext {
    private lastStartedShowing?: SubtitleModel;
    private observedPosition?: number;
    private seekOrigin?: number;
    private repeatCue?: SubtitleModel;

    onStartedShowing?: (subtitle: SubtitleModel) => void;
    onWillStopShowing?: (subtitle: SubtitleModel) => void;

    repeatStart(cue: SubtitleModel) {
        this.repeatCue = cue;
        return sentenceStart(cue.start);
    }

    // Follow the source clock across each padded end, even when polling skips
    // the nominal end. The interval tree stores each cue through end - 1.
    observeEnd(now: number, duration: number, subtitlesIn: (start: number, end: number) => SubtitleModel[]) {
        const previous = this.observedPosition;
        this.observedPosition = now;
        if (previous === undefined || now < previous) {
            this.seekTo(now);
            return;
        }
        if (now === previous || (!this.onWillStopShowing && !this.repeatCue)) return;

        let next: SubtitleModel | undefined;
        let nextEnd = Infinity;
        const from = Math.max(0, previous - sentenceEndPaddingMs - 1);
        const nearby = subtitlesIn(from, now + sentenceEndPaddingMs);
        for (const cue of nearby) {
            if (this.repeatCue && !sameCue(cue, this.repeatCue)) continue;
            if (cue.end <= (this.seekOrigin ?? 0)) continue;

            const endMs = subtitleEnd(cue, duration, nearby);
            if (endMs > previous && endMs <= now && endMs < nextEnd) {
                next = cue;
                nextEnd = endMs;
            }
        }

        // The first boundary owns this sample. A pause or repeat can change
        // playback, so crossing more than one end cannot dispatch twice.
        if (next) {
            this.repeatCue = undefined;
            this.onWillStopShowing?.(next);
        }
    }

    startedShowing(subtitle: SubtitleModel) {
        if (this.repeatCue && !sameCue(subtitle, this.repeatCue)) return;
        if (subtitle.start === this.lastStartedShowing?.start) return;

        this.onStartedShowing?.(subtitle);
        this.lastStartedShowing = subtitle;
    }

    seekTo(position: number) {
        this.observedPosition = position;
        this.seekOrigin = position;
        this.lastStartedShowing = undefined;
        if (this.repeatCue && Math.abs(position - sentenceStart(this.repeatCue.start)) > 50) {
            this.repeatCue = undefined;
        }
    }

    clear() {
        this.observedPosition = undefined;
        this.seekOrigin = undefined;
        this.lastStartedShowing = undefined;
        this.repeatCue = undefined;
    }
}
