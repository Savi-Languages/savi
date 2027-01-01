import type { VideoBinding } from './VideoBinding';
import { storedAccount } from '@/savi/account';
import { deriveEpisodeId } from '@/savi/watch-review/episode';
import { validPosition, type UpdatePosition } from '../update-alert';

const hex = (bytes: Uint8Array) => Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('');

function mediaIdentity(page: string, source: string) {
    const episode = deriveEpisodeId(page, '');
    if (episode?.startsWith('youtube:') || episode?.startsWith('netflix:')) return episode;
    // An object URL or a title alone cannot identify a generic video on the next visit.
    if (/^(file|https?):\/\//.test(source)) return [page, source];
}

function seekable(video: HTMLMediaElement, seconds: number) {
    for (let i = 0; i < video.seekable.length; i++) {
        if (video.seekable.start(i) <= seconds && video.seekable.end(i) >= seconds) return true;
    }
    return false;
}

// Both resume and Saved must still refer to the same live video after async identity checks.
export function seekSnapshot(binding: VideoBinding, deadline: number) {
    const { video, subtitleController: controller, _registeredVideoSrc: src, _syncedTimestamp: selection } = binding;
    const { currentTime, currentSrc, duration } = video;
    const { subtitles, subtitleFileNames, translationTracks } = controller;
    const page = window.location.href;
    const current = () =>
        video.isConnected &&
        binding.uniqueVideoSource(src) &&
        binding.subscribed &&
        binding.synced &&
        !binding.recordingMedia &&
        binding._syncedTimestamp === selection &&
        binding._registeredVideoSrc === src &&
        binding._lastSyncedLocation === page &&
        window.location.href === page &&
        controller.subtitles === subtitles &&
        controller.subtitleFileNames === subtitleFileNames &&
        video.currentSrc === currentSrc &&
        video.duration === duration &&
        video.readyState >= 1 &&
        Date.now() < deadline;
    return { video, subtitles, subtitleFileNames, translationTracks, page, currentTime, currentSrc, duration, current };
}

// The digest is computed inside the video frame. No URL, filename, caption, account identifier
// or file handle is returned to the worker or added to the report.
export async function updatePosition(binding: VideoBinding, position: UpdatePosition | undefined, deadline: number) {
    const { video, subtitles, subtitleFileNames, translationTracks, page, currentTime, currentSrc, duration, current } =
        seekSnapshot(binding, deadline);
    const identity = mediaIdentity(page, currentSrc);
    if (
        !identity ||
        !Number.isFinite(deadline) ||
        deadline <= Date.now() ||
        (position !== undefined && !validPosition(position)) ||
        !Number.isFinite(duration) ||
        duration <= 0 ||
        !Number.isFinite(currentTime) ||
        currentTime < 0 ||
        currentTime > duration ||
        !subtitles?.length ||
        !subtitleFileNames?.length ||
        subtitles.some((s) => s.textImage)
    )
        return { ok: false };

    if (!current()) return { ok: false };
    const owner = (await storedAccount())?.userId;
    const salt = position?.salt ?? hex(crypto.getRandomValues(new Uint8Array(16)));
    const seconds = position?.seconds ?? currentTime;
    const savedAt = position?.savedAt ?? Date.now();
    const input = JSON.stringify([
        salt,
        savedAt,
        seconds,
        owner,
        identity,
        duration,
        subtitleFileNames,
        [...(translationTracks ?? [])].sort(),
        subtitles.map((s) => [s.track, s.originalStart ?? s.start, s.originalEnd ?? s.end, s.originalText ?? s.text]),
    ]);
    const fingerprint = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))));
    if (owner !== (await storedAccount())?.userId || !current() || seconds > duration) return { ok: false };
    if (!position) return { ok: true, position: { seconds, savedAt, salt, fingerprint } };
    if (position.fingerprint !== fingerprint || !validPosition(position)) return { ok: false };
    return confirmedSeek(binding, seconds, currentTime, deadline, current);
}

export async function confirmedSeek(
    binding: VideoBinding,
    seconds: number,
    initialTime: number,
    deadline: number,
    current: () => boolean
) {
    const { video } = binding;
    if (
        !current() ||
        video.seeking ||
        Math.abs(video.currentTime - initialTime) > (video.paused ? 0.001 : 0.5) ||
        !seekable(video, seconds)
    )
        return { ok: false };

    if (Math.abs(video.currentTime - seconds) <= 0.001) return { ok: true };
    // currentTime can report the target before the decoder accepts a seek.
    const ok = await new Promise<boolean>((resolve) => {
        const finish = (success: boolean) => {
            clearTimeout(timeout);
            video.removeEventListener('seeked', complete);
            video.removeEventListener('error', fail);
            video.removeEventListener('emptied', fail);
            resolve(success);
        };
        const complete = () =>
            finish(current() && !video.seeking && !video.error && Math.abs(video.currentTime - seconds) < 0.1);
        const fail = () => finish(false);
        const timeout = setTimeout(fail, Math.max(0, deadline - Date.now()));
        video.addEventListener('seeked', complete);
        video.addEventListener('error', fail);
        video.addEventListener('emptied', fail);
        try {
            binding.seek(seconds);
        } catch {
            fail();
        }
    });
    return { ok };
}
