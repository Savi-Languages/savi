import { SubtitleModel, IndexedSubtitleModel } from '@/lib';

import { SubtitleSlice } from '@/lib/subtitle-collection';
import { nextStartAfter, subtitlesToDisplay } from '@/savi/subtitles/hold-subtitle';
import {
    SubtitleAnnotations,
    ANNOTATIONS_VIDEO_RENDER_BEHIND_MS,
    ANNOTATIONS_VIDEO_RENDER_AHEAD_MS,
} from '@/lib/subtitle-annotations';

export class DisplayCueSelector {
    /** Ascending cue starts, used to resolve the next cue for the display hold
     *  (`slice.nextToShow` comes back empty during exactly the gaps the hold
     *  covers). Rebuilt lazily whenever the subtitle ARRAY IDENTITY changes —
     *  priming it from the `subtitles` setter was not enough, because subtitles
     *  also arrive by paths that bypass it. */
    private _sortedCueStarts: number[] = [];
    private _sortedCueStartsSource?: IndexedSubtitleModel[];

    findShowing(
        slice: SubtitleSlice<IndexedSubtitleModel>,
        timestampMs: number,
        current: () => IndexedSubtitleModel[],
        holdMs: number,
        trackEnabled: (subtitle: SubtitleModel) => boolean
    ): IndexedSubtitleModel[] {
        // Display-only hold over the silence a cue leaves behind — the cue's
        // real start/end are untouched, so mining, condensing and ear-time all
        // still use true timings. See savi/hold-subtitle.ts.
        const heldEnd = slice.showing.length === 0 ? maxEnd(slice.lastShown) : undefined;
        const nextStart = heldEnd === undefined ? undefined : nextStartAfter(this._cueStarts(current()), heldEnd);
        const displayed = subtitlesToDisplay(slice, timestampMs, holdMs, nextStart);
        return displayed.filter(trackEnabled).sort((s1, s2) => s1.track - s2.track);
    }

    /** Sorted cue starts for the current subtitle list, rebuilt only when that
     *  list is replaced — the render loop calls this every tick during a gap. */
    private _cueStarts(current: IndexedSubtitleModel[]): number[] {
        if (this._sortedCueStartsSource !== current) {
            this._sortedCueStartsSource = current;
            this._sortedCueStarts = current.map((s) => s.start).sort((a, b) => a - b);
        }

        return this._sortedCueStarts;
    }
}

function maxEnd(subtitles: { end: number }[] | undefined): number | undefined {
    return subtitles === undefined || subtitles.length === 0 ? undefined : Math.max(...subtitles.map((s) => s.end));
}

export function formatSubtitleOffset(offset: number): string {
    const roundedOffset = Math.floor(offset);
    return roundedOffset >= 0 ? '+' + roundedOffset + ' ms' : roundedOffset + ' ms';
}

export function subtitleWindow(annotations: SubtitleAnnotations, now: number): IndexedSubtitleModel[] {
    const windowSubtitles = annotations.subtitlesIn(
        now - ANNOTATIONS_VIDEO_RENDER_BEHIND_MS,
        now + ANNOTATIONS_VIDEO_RENDER_AHEAD_MS
    );
    if (!windowSubtitles.length) {
        const { lastShown, nextToShow } = annotations.subtitlesAt(now);
        for (const subtitle of lastShown ?? []) windowSubtitles.push(subtitle);
        for (const subtitle of nextToShow ?? []) windowSubtitles.push(subtitle);
    }
    return windowSubtitles;
}

export function currentSubtitleIndex(
    subtitles: IndexedSubtitleModel[],
    now: number,
    disabledTracks: { [key: number]: boolean | undefined }
): number | null {
    let index = null;

    for (let i = 0; i < subtitles.length; ++i) {
        const s = subtitles[i];

        if (now >= s.start && now < s.end && (typeof s.track === 'undefined' || !disabledTracks[s.track])) {
            index = i;
            break;
        }
    }
    return index;
}

export function offsetSubtitleTimes(subtitles: IndexedSubtitleModel[], offset: number) {
    return subtitles.map((s) => ({
        text: s.text,
        textImage: s.textImage,
        start: s.originalStart + offset,
        originalStart: s.originalStart,
        end: s.originalEnd + offset,
        originalEnd: s.originalEnd,
        track: s.track,
        index: s.index,
    }));
}
