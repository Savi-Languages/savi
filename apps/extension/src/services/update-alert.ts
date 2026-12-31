import { storedAccount } from '@/savi/account';

const shouldShowKey = 'shouldShowUpdateAlert';
const lastUpdateAlertVersionKey = 'lastUpdateAlertVersion';
const pendingKey = 'soak.update.pending';
const deferredKey = 'soak.update.deferred';
export const positionKey = 'soak.update.position';
export const positionLifetime = 86400000;

export async function updateProfile() {
    const owner = (await storedAccount())?.userId;
    if (!owner) return 'guest';
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('savi-update:' + owner));
    return Array.from(new Uint8Array(digest), (v) => v.toString(16).padStart(2, '0')).join('');
}

export interface UpdatePosition {
    seconds: number;
    savedAt: number;
    salt: string;
    fingerprint: string;
}

export function validPosition(value: unknown): value is UpdatePosition {
    const p = value as Partial<UpdatePosition> | undefined;
    const now = Date.now();
    return (
        typeof p?.seconds === 'number' &&
        Number.isFinite(p.seconds) &&
        p.seconds >= 0 &&
        typeof p.savedAt === 'number' &&
        p.savedAt <= now &&
        now - p.savedAt < positionLifetime &&
        typeof p.salt === 'string' &&
        /^[a-f0-9]{32}$/.test(p.salt) &&
        typeof p.fingerprint === 'string' &&
        /^[a-f0-9]{64}$/.test(p.fingerprint)
    );
}

const validVersion = (version: unknown): version is string =>
    typeof version === 'string' && /^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(version);

export async function recordPendingUpdate(to: string) {
    const from = browser.runtime.getManifest().version;
    if (validVersion(to) && to !== from) await browser.storage.local.set({ [pendingKey]: { from, to } });
}

export async function readUpdateNotice() {
    const data = await browser.storage.local.get([pendingKey, deferredKey, positionKey]);
    const pending = data[pendingKey] as { from?: string; to?: string } | undefined;
    const current = browser.runtime.getManifest().version;
    const version =
        pending?.from === current && validVersion(pending.to) && pending.to !== current ? pending.to : undefined;
    const profile = await updateProfile();
    const position = (data[positionKey] as Record<string, unknown> | undefined)?.[profile];
    return {
        profile,
        version,
        deferred: !!version && version === data[deferredKey],
        position: validPosition(position) ? position : undefined,
    };
}

export async function deferUpdate(version: string) {
    if ((await readUpdateNotice()).version === version) await browser.storage.local.set({ [deferredKey]: version });
}

export const enqueueUpdateAlert = async () => {
    await browser.storage.local.remove([pendingKey, deferredKey]);
    const result = await browser.storage.local.get(lastUpdateAlertVersionKey);
    const lastUpdateVersion = result && result[lastUpdateAlertVersionKey];

    if (lastUpdateVersion === browser.runtime.getManifest().version) {
        return;
    }

    await browser.storage.local.set({ [shouldShowKey]: true });
};

export const shouldShowUpdateAlert = async () => {
    const result = await browser.storage.local.get({ [shouldShowKey]: false });
    const shouldShow = result ? result[shouldShowKey] : false;

    if (shouldShow) {
        await browser.storage.local.remove(shouldShowKey);
        await browser.storage.local.set({ [lastUpdateAlertVersionKey]: browser.runtime.getManifest().version });
    }

    return shouldShow;
};
