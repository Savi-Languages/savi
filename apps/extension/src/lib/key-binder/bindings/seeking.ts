import { SubtitleModel } from '../../model';
import { isTrackSeekable, SeekableTracks } from '../../settings/settings';

export function adjacentSubtitle(
    forward: boolean,
    time: number,
    subtitles: SubtitleModel[],
    seekableTracks: SeekableTracks
) {
    const now = time;
    let adjacentSubtitleIndex = -1;
    let minDiff = Number.MAX_SAFE_INTEGER;

    for (let i = 0; i < subtitles.length; ++i) {
        const s = subtitles[i];

        if (!isTrackSeekable(seekableTracks, s.track)) {
            continue;
        }

        const diff = forward ? s.start - now : now - s.start;

        if (minDiff <= diff) {
            continue;
        }

        if (forward && now < s.start) {
            minDiff = diff;
            adjacentSubtitleIndex = i;
        } else if (!forward && now > s.start) {
            minDiff = diff;
            adjacentSubtitleIndex = now < s.end ? Math.max(0, i - 1) : i;
        }
    }

    if (adjacentSubtitleIndex !== -1) {
        return subtitles[adjacentSubtitleIndex];
    }

    return null;
}
