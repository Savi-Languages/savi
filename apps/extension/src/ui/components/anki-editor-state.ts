import type { AnkiEditorFields, AudioModel, CardModel } from '@/lib/model';
import { joinSubtitles, subtitleIntersectsTimeInterval } from '@/lib/util';

export function recordedInterval(audio?: Pick<AudioModel, 'start' | 'end'>) {
    return audio?.start !== undefined && audio.end !== undefined ? [audio.start, audio.end] : undefined;
}

export function snapshotEditorFields({ track1, track2, track3, tags }: AnkiEditorFields): AnkiEditorFields {
    return { track1, track2, track3, tags: tags?.slice() };
}

export function editorSelection(
    { subtitle, surroundingSubtitles }: Pick<CardModel, 'subtitle' | 'surroundingSubtitles'>,
    interval?: number[],
    editorFields?: AnkiEditorFields
) {
    const timestampInterval = interval ?? [subtitle.start, subtitle.end];
    const selectedSubtitles = surroundingSubtitles.filter((s) => subtitleIntersectsTimeInterval(s, timestampInterval));
    const trackText = (track: number) => joinSubtitles(selectedSubtitles.filter((s) => s.track === track));
    const fields = editorFields ?? { track1: trackText(0), track2: trackText(1), track3: trackText(2) };
    return { timestampInterval, selectedSubtitles, ...fields };
}
