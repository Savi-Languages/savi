import { storedAccount } from '../account';
import { notifyStudyChange } from './study-changes';
import { targetCloud, TargetCloudHttpError } from './target-service';
import type { StudyMessage, StudyStatus } from './video-study';

const active = new Map<string, Promise<StudyStatus>>();
export function studySubtitle(
    url: string,
    request: StudyMessage,
    current: () => Promise<boolean> = async () => true
): Promise<StudyStatus> {
    const { account, item, focus, meaning, action, actionId } = request;
    if (!account) return Promise.resolve('signed-out');
    if (
        !item ||
        !['save_bookmark', 'admit', 'already_known'].includes(action) ||
        typeof actionId !== 'string' ||
        !actionId ||
        typeof focus !== 'string' ||
        !focus.trim() ||
        typeof meaning !== 'string' ||
        typeof item.lineText !== 'string' ||
        !item.lineText.trim() ||
        !Number.isSafeInteger(item.lineStartMs) ||
        !Number.isSafeInteger(item.lineEndMs) ||
        item.lineStartMs < 0 ||
        item.lineEndMs <= item.lineStartMs ||
        item.lineEndMs - item.lineStartMs > 120000 ||
        !item.lang ||
        !item.episodeId ||
        item.lineText.length > 16000 ||
        focus.length > 512
    )
        return Promise.resolve('unavailable');
    const key = JSON.stringify([
        url,
        account,
        item.lang,
        item.episodeId,
        item.lineStartMs,
        item.lineEndMs,
        item.lineText,
        focus,
        meaning,
        request.phrase,
        action,
    ]);
    const pending = active.get(key);
    if (pending) return pending;
    async function write(): Promise<StudyStatus> {
        if ((await storedAccount())?.userId !== account) return 'changed';
        const cloud = await targetCloud(url);
        if (cloud.user !== account || !(await current())) return 'changed';
        const row = await cloud.request('/v2/watch-review', 'POST', {
            lang: item.lang,
            episodeId: item.episodeId,
            episodeTitle: item.episodeTitle,
            show: item.show,
            lineText: item.lineText,
            lineStartMs: item.lineStartMs,
            lineEndMs: item.lineEndMs,
            kind: 'bookmark',
            bookmarked: action === 'save_bookmark',
            focus,
            meaning,
            reason: request.phrase ? 'Saved phrase' : 'Saved while watching',
        });
        await cloud.check();
        if (
            !row?.id ||
            row.lang !== item.lang ||
            row.episodeId !== item.episodeId ||
            row.lineStartMs !== item.lineStartMs ||
            row.lineEndMs !== item.lineEndMs ||
            row.lineText !== item.lineText ||
            row.focus !== focus
        )
            return 'unavailable';
        // Older captures can have no gloss. Two explicit senses on the same
        // cue must not silently change one another's study decisions.
        const gloss = typeof row.meaning === 'string' ? row.meaning.trim() : '';
        if (gloss && meaning.trim() && gloss !== meaning.trim()) return 'conflict';
        if (row.kind === 'bookmark' && !/\s/u.test(focus.trim())) {
            if ((row.reason === 'Saved phrase') !== request.phrase) return 'conflict';
        }
        if (action === 'save_bookmark' && row.bookmarked === true) return 'saved';
        if (row.feedback === 'already_known') {
            if (action === 'already_known') return 'known';
            if (action === 'admit') return 'already-known';
        }
        // Even a scheduled row can be hidden by a Known decision on
        // another cue. The idempotent PUT checks the current word state.
        // The learner may have switched languages or closed this video
        // while the server was resolving the exact source.
        if (!(await current())) return 'changed';
        const result = await cloud.request('/v2/watch-review/' + encodeURIComponent(row.id), 'PUT', {
            rating: action,
            actionId,
        });
        await cloud.check();
        if (result?.id !== row.id) return 'unavailable';
        if (action === 'save_bookmark') {
            if (result.bookmarked === true) return 'saved';
            if (result.bookmarked !== false) return 'unavailable';
        } else {
            if (result.feedback === 'already_known') return action === 'already_known' ? 'known' : 'already-known';
            if (action === 'admit' && result.state === 'scheduled' && !result.dismissed) return 'learning';
        }
        // Replaying an accepted action returns the current row. A newer
        // edit wins. Do not treat a partial response as a confirmed edit.
        return result.kind && result.state && result.focus === focus && result.episodeId === item.episodeId
            ? 'superseded'
            : 'unavailable';
    }
    const task = write()
        .then(async (result) => {
            if (['known', 'learning', 'saved', 'already-known'].includes(result)) await notifyStudyChange();
            return result;
        })
        .catch(async (error): Promise<StudyStatus> => {
            if ((await storedAccount().catch(() => undefined))?.userId !== account) return 'changed';
            if (error instanceof TargetCloudHttpError) {
                if (error.status === 401) return 'signed-out';
                if (error.status === 403) return 'denied';
                if (error.status === 409 && action === 'admit') {
                    return error.code === 'watch_already_known' ? 'already-known' : 'blocked';
                }
                if (error.status < 500 && ![408, 429].includes(error.status)) return 'unavailable';
            }
            return 'offline';
        })
        .finally(() => active.delete(key));
    active.set(key, task);
    return task;
}
