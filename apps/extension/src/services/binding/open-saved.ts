import { storedAccount } from '@/savi/account';
import { savedPoint, validPoint, type SavedPoint } from '@/savi/watch-review/saved-examples';
import { seekSnapshot, confirmedSeek } from './update-position';
import type { VideoBinding } from './VideoBinding';

export async function openSaved(binding: VideoBinding, point: SavedPoint, deadline: number) {
    if (!validPoint(point) || !Number.isFinite(deadline) || deadline > Date.now() + 8000) return { ok: false };
    const { current, subtitles, duration, currentTime } = seekSnapshot(binding, deadline);
    const lang = binding._saviLanguageApplied;
    const episode = () => binding.saviCaptureController.targetMetadata().episodeId;
    const id = episode();
    if (
        !id ||
        !lang ||
        !current() ||
        !subtitles?.length ||
        !Number.isFinite(duration) ||
        !Number.isFinite(currentTime) ||
        point.start / 1000 >= duration
    )
        return { ok: false };

    const primary = () =>
        subtitles.filter(
            (row) =>
                (row.track ?? 0) === 0 && Math.round(row.start) === point.start && Math.round(row.end) === point.end
        );
    const cue = primary()[0];
    const text = cue?.text.trim();
    if (!text || cue.textImage) return { ok: false };

    // An offset or text edit may mutate a subtitle without replacing the array.
    const matches = () => {
        if (!current() || !binding._saviLanguageActive || binding._saviLanguageApplied !== lang || episode() !== id)
            return false;
        const rows = primary();
        return rows.length === 1 && rows[0] === cue && cue.text.trim() === text && !cue.textImage;
    };
    const owner = (await storedAccount())?.userId;
    if (!owner || !matches()) return { ok: false };
    const expected = await savedPoint(owner, lang, id, point.start, point.end, text, point.salt);
    if (expected.fingerprint !== point.fingerprint || (await storedAccount())?.userId !== owner) return { ok: false };
    return confirmedSeek(binding, point.start / 1000, currentTime, deadline, matches);
}
