import { SpeechAccumulator } from '@savi/shared/speech-stats';

const PRIMARY_TRACK = 0;

/** The displayed-cue slice this needs (structurally satisfied by asbplayer's
 *  SubtitleModel). */
export interface ShownSubtitleLike {
    readonly text: string;
    readonly start: number; // ms, media time
    readonly end: number;
    readonly track?: number;
}

/** Only primary-track cues represent the language being studied. */
export class SubtitleSpeechAccumulator {
    private readonly _speech = new SpeechAccumulator();

    addShownSubtitle(subtitle: ShownSubtitleLike): void {
        if ((subtitle.track ?? PRIMARY_TRACK) !== PRIMARY_TRACK) {
            return;
        }
        this._speech.addLine({ startMs: subtitle.start, endMs: subtitle.end, text: subtitle.text ?? '' });
    }

    drain() {
        return this._speech.drain();
    }
}
