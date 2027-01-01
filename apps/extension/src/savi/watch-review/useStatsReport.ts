import { useEffect, useState } from 'react';
import { currentAccessToken, storedAccount } from '../account';
import { ROAMING_CACHE_KEY, TARGET_LANGUAGE_SYNC_KEY } from '../cloud-settings';
import { resolveCloudBase } from '../cloud-client';
import { localStatsDay, StatsAccessError, type StatsArgs } from './personal-stats';
import { STUDY_CHANGED_KEY } from './study-changes';

async function tokenForReport() {
    const token = await currentAccessToken();
    return token && (await storedAccount())?.accessToken === token ? token : undefined;
}

export function reportArgs(cloudUrl: string, signal: AbortSignal): StatsArgs {
    return [
        resolveCloudBase(cloudUrl),
        async () => ({ owner: (await storedAccount())?.userId }),
        tokenForReport,
        signal,
    ];
}

export function useStatsReport<T>(cloudUrl: string, open: boolean, read: (...args: StatsArgs) => Promise<T>) {
    const [revision, retry] = useState(0);
    const [report, show] = useState<T>();
    const [status, setStatus] = useState('');
    useEffect(() => {
        if (!open) {
            show(undefined);
            setStatus('');
            return;
        }
        let controller: AbortController | undefined;
        let timer: ReturnType<typeof setTimeout>;
        const load = () => {
            clearTimeout(timer);
            controller?.abort();
            controller = new AbortController();
            const { signal } = controller;
            show(undefined);
            if (!navigator.onLine) {
                setStatus('Offline. Reconnect to refresh stats.');
                return;
            }
            setStatus('Loading stats…');
            timer = setTimeout(load, Math.max(1, localStatsDay().toMs - Date.now()));
            void read(...reportArgs(cloudUrl, signal))
                .then((data) => {
                    if (!signal.aborted) {
                        show(data);
                        setStatus('');
                    }
                })
                .catch((e) => {
                    if (!signal.aborted) setStatus(e instanceof StatsAccessError ? e.message : 'Stats unavailable.');
                });
        };
        const changed = (changes: Record<string, unknown>) => {
            if (
                STUDY_CHANGED_KEY in changes ||
                'saviAccount' in changes ||
                ROAMING_CACHE_KEY in changes ||
                TARGET_LANGUAGE_SYNC_KEY in changes
            )
                load();
        };
        browser.storage.onChanged.addListener(changed);
        window.addEventListener('focus', load);
        window.addEventListener('online', load);
        window.addEventListener('offline', load);
        load();
        return () => {
            clearTimeout(timer);
            controller?.abort();
            browser.storage.onChanged.removeListener(changed);
            window.removeEventListener('focus', load);
            window.removeEventListener('online', load);
            window.removeEventListener('offline', load);
        };
    }, [open, cloudUrl, revision, read]);
    return { report, status, refresh: () => retry((n) => n + 1) };
}
