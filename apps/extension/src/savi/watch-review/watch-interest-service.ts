import { storedAccount } from '../account';
import { resolveCloudBase } from '../cloud-client';
import { targetCloud } from './target-service';
import { notifyStudyChange } from './study-changes';
const localModeKey = (base: string, account?: string) =>
    `saviLocalImmersionMode:${JSON.stringify([base, account ?? null])}`;
const validMode = (mode: unknown): mode is string =>
    typeof mode === 'string' && ['watch', 'explore', 'listen'].includes(mode);
type LocalMode = { mode: string; at: number };
const localModeRecord = (value: unknown): LocalMode | undefined => {
    if (validMode(value)) return { mode: value, at: 0 }; // pre-timestamp builds
    if (
        typeof value === 'object' &&
        value !== null &&
        validMode((value as LocalMode).mode) &&
        Number.isFinite((value as LocalMode).at)
    )
        return { mode: (value as LocalMode).mode, at: Math.max(0, (value as LocalMode).at) };
    return undefined;
};
const PREFIX = 'saviWatchInterest:';
const cacheKey = (base: string, user: string) => `saviWatchInterestPreference:${base}:${user}`;
const definitiveClientError = (error: unknown) => {
    const status = (error as { status?: unknown } | null)?.status;
    return status === 400 || status === 413 || status === 422;
};
export async function watchInterestConfig(url: string) {
    const account = await storedAccount();
    const base = resolveCloudBase(url);
    const localKey = localModeKey(base, account?.userId);
    const localMode = localModeRecord((await browser.storage.local.get(localKey))[localKey]);
    if (!account) return { account: undefined, enabled: false, mode: localMode?.mode ?? 'watch' };
    if (localMode) {
        // A local choice never waits on the network. Refresh consent separately;
        // selecting Explore is not consent to collect paused hovers.
        void refreshAccountConfig(url, account.userId).catch(() => {});
        const key = cacheKey(base, account.userId);
        const cached = (await browser.storage.local.get(key))[key] as { enabled?: boolean; at?: number } | undefined;
        return {
            account: account.userId,
            mode: localMode.mode,
            enabled: cached?.enabled === true && Date.now() - (cached.at ?? 0) < 86400000,
        };
    }
    return refreshAccountConfig(url, account.userId);
}
async function refreshAccountConfig(url: string, userId: string) {
    const base = resolveCloudBase(url);
    const key = cacheKey(base, userId);
    try {
        const cloud = await targetCloud(url);
        if (cloud.user !== userId) throw new Error('Account changed');
        const settings = (await cloud.request('/v2/settings')).settings;
        const cloudMode = ['watch', 'explore', 'listen'].includes(settings?.saviImmersionMode?.value)
            ? settings.saviImmersionMode.value
            : 'watch';
        const cloudModeAt = Number.isFinite(settings?.saviImmersionMode?.updatedAtMs)
            ? settings.saviImmersionMode.updatedAtMs
            : 0;
        const enabled = settings?.saviSavePausedHovers?.value === true;
        await cloud.check();
        if ((await storedAccount())?.userId !== userId) throw new Error('Account changed');
        const localKey = localModeKey(base, userId);
        const local = localModeRecord((await browser.storage.local.get(localKey))[localKey]);
        const localWins = local !== undefined && local.at >= cloudModeAt;
        const mode = localWins ? local.mode : cloudMode;
        const modeAt = localWins ? local.at : cloudModeAt;
        if (localWins && local.at > cloudModeAt) {
            await cloud.request('/v2/settings/saviImmersionMode', 'PUT', {
                value: local.mode,
                updatedAtMs: local.at,
            });
        } else if (!localWins) {
            await browser.storage.local.set({ [localKey]: { mode: cloudMode, at: cloudModeAt } });
        }
        await browser.storage.local.set({ [key]: { enabled, mode, modeAt, at: Date.now() } });
        return { account: cloud.user, enabled, mode };
    } catch {
        const current = await storedAccount();
        if (current?.userId !== userId) {
            return { account: current?.userId, mode: 'watch', enabled: false };
        }
        // Offline continuation is allowed only after explicit opt-in on this backend/account.
        const cached = (await browser.storage.local.get(key))[key] as
            | { enabled?: boolean; mode?: string; at: number }
            | undefined;
        const localKey = localModeKey(base, userId);
        const latest = localModeRecord((await browser.storage.local.get(localKey))[localKey]);
        return {
            account: userId,
            mode: latest?.mode ?? cached?.mode ?? 'watch',
            enabled: cached?.enabled === true && Date.now() - (cached?.at ?? 0) < 86400000,
        };
    }
}
export async function queueWatchInterest(url: string, account: string, item: any) {
    const config = await watchInterestConfig(url);
    if (
        (item?.kind === 'hover' && (!config.enabled || config.mode !== 'explore')) ||
        config.account !== account ||
        (await storedAccount())?.userId !== account
    )
        return { ok: false };
    const untimed = item?.textTiming === 'untimed';
    if (
        !['hover', 'bookmark'].includes(item?.kind) ||
        (item.kind === 'hover' && (!Number.isSafeInteger(item.dwellMs) || item.dwellMs < 1500)) ||
        typeof item.lineText !== 'string' ||
        item.lineText.length > 16000 ||
        !Number.isSafeInteger(item.lineStartMs) ||
        !Number.isSafeInteger(item.lineEndMs) ||
        (untimed
            ? item.lineStartMs !== 0 ||
              item.lineEndMs !== 0 ||
              item.screenshotDataUrl !== undefined ||
              !item.lineText.trim() ||
              (item.focus !== undefined && typeof item.focus !== 'string')
            : item.lineStartMs < 0 ||
              item.lineEndMs <= item.lineStartMs ||
              item.lineEndMs - item.lineStartMs > 120000) ||
        (item.textTiming !== undefined && !['timed', 'untimed'].includes(item.textTiming)) ||
        typeof item.episodeId !== 'string' ||
        typeof item.lang !== 'string' ||
        (item.screenshotDataUrl !== undefined &&
            (typeof item.screenshotDataUrl !== 'string' ||
                item.screenshotDataUrl.length > 240000 ||
                !/^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(item.screenshotDataUrl)))
    )
        return { ok: false };
    const base = resolveCloudBase(url);
    const key =
        PREFIX +
        JSON.stringify([
            base,
            account,
            item.lang,
            item.episodeId,
            item.lineStartMs,
            item.kind,
            ...(untimed ? [item.lineText.trim(), item.focus?.trim() ?? ''] : []),
        ]);
    const pending = (await browser.storage.local.get(key))[key] as { restoreId?: string; retryAt?: number } | undefined;
    // A deliberate new save during backoff can follow a removal on another
    // client. Automatic retries still use the original action and deadline.
    if (!pending || (item.kind === 'bookmark' && pending.restoreId && (pending.retryAt ?? 0) > Date.now()))
        await browser.storage.local.set({ [key]: { base, account, item } });
    void drainWatchInterest(url).catch(() => {});
    return { ok: true };
}
type QueuedBookmark = {
    item: {
        lang: string;
        episodeId: string;
        lineText: string;
        lineStartMs: number;
        lineEndMs: number;
        focus?: string;
    };
    restoreId?: string;
};

async function saveBookmark(cloud: Awaited<ReturnType<typeof targetCloud>>, key: string, row: QueuedBookmark) {
    const { item } = row;
    const saved = await cloud.request('/v2/watch-review', 'POST', item);
    await cloud.check();
    if (
        typeof saved?.id !== 'string' ||
        !saved.id ||
        saved.lang !== item.lang ||
        saved.episodeId !== item.episodeId ||
        saved.lineStartMs !== item.lineStartMs ||
        saved.lineEndMs !== item.lineEndMs ||
        saved.lineText?.trim() !== item.lineText.trim() ||
        (saved.focus ?? '').trim() !== (item.focus ?? '').trim()
    )
        throw Error('Saved source changed');

    // Older bookmarks have no independent flag. A duplicate POST can also
    // return a row whose flag was explicitly cleared in Saved.
    if (saved.bookmarked === true || (saved.bookmarked == null && saved.kind === 'bookmark' && !saved.dismissed))
        return;
    const replay = !!row.restoreId;
    if (!row.restoreId) {
        row.restoreId = crypto.randomUUID();
        await browser.storage.local.set({ [key]: row });
    }
    await cloud.check();
    const result = await cloud.request('/v2/watch-review/' + encodeURIComponent(saved.id), 'PUT', {
        rating: 'save_bookmark',
        actionId: row.restoreId,
    });
    await cloud.check();
    if (result?.id !== saved.id) throw Error('Bookmark source changed');
    // Replaying an applied action returns the current row. A later removal
    // wins and must not block a new save of this moment.
    if (replay && result.bookmarked === false) return;
    if (result.bookmarked !== true) throw Error('Bookmark restoration was not confirmed');
}

let draining: Promise<void> | undefined;
export function drainWatchInterest(url: string): Promise<void> {
    if (draining) return draining;
    let changed = false;
    draining = (async () => {
        const account = (await storedAccount())?.userId;
        if (!account) return;
        const base = resolveCloudBase(url);
        const entries = Object.entries(await browser.storage.local.get(null)).filter(
            ([key, raw]) => key.startsWith(PREFIX) && (raw as any)?.account === account && (raw as any)?.base === base
        );
        if (!entries.length) return;
        const cloud = await targetCloud(url);
        if (cloud.user !== account) return;
        const settings = (await cloud.request('/v2/settings')).settings;
        const enabled = settings?.saviSavePausedHovers?.value === true;
        for (const [key, raw] of entries) {
            const row = raw as any;
            if (!key.startsWith(PREFIX) || row.account !== cloud.user || row.base !== base) continue;
            await cloud.check();
            if (row.retryAt && row.retryAt > Date.now() && (enabled || row.item.kind === 'bookmark')) continue;
            try {
                if (row.item.kind === 'bookmark') {
                    await saveBookmark(cloud, key, row);
                    changed = true;
                } else if (enabled) {
                    await cloud.request('/v2/watch-review', 'POST', row.item);
                    changed = true;
                }
                await browser.storage.local.remove(key);
            } catch (error) {
                if (definitiveClientError(error)) {
                    // These are validation-shaped permanent failures: retrying
                    // the same immutable outbox row can never make it valid.
                    await browser.storage.local.remove(key);
                } else {
                    // Auth expiry, throttling, timeouts, server faults, and
                    // network uncertainty may all recover; keep the evidence.
                    await browser.storage.local.set({ [key]: { ...row, retryAt: Date.now() + 15 * 60000 } });
                }
            }
        }
    })().finally(async () => {
        draining = undefined;
        if (changed) await notifyStudyChange();
    });
    return draining;
}
export function bindWatchInterestDrain(url: () => Promise<string>) {
    const drain = () => {
        void url()
            .then(drainWatchInterest)
            .catch(() => {});
    };
    browser.alarms.onAlarm.addListener((alarm) => {
        if (alarm.name === 'savi-watch-interest') drain();
    });
    void browser.alarms.create('savi-watch-interest', { periodInMinutes: 1 });
    drain();
}

/** Explicit mode choices belong to this browser and account, including signed-out use. */
export async function setImmersionMode(url: string, mode: string) {
    if (!validMode(mode)) return { ok: false };
    const account = await storedAccount();
    const at = Date.now();
    const key = localModeKey(resolveCloudBase(url), account?.userId);
    await browser.storage.local.set({ [key]: { mode, at } });
    if (account) {
        void targetCloud(url)
            .then(async (cloud) => {
                if (cloud.user !== account.userId || (await storedAccount())?.userId !== account.userId) return;
                await cloud.request('/v2/settings/saviImmersionMode', 'PUT', { value: mode, updatedAtMs: at });
            })
            .catch(() => {});
    }
    return { ok: true, mode };
}
