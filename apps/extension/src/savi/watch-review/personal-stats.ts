export function localStatsDay(now = new Date()) {
    const from = new Date(now);
    from.setHours(0, 0, 0, 0);
    // A skipped midnight can normalize to 01:00. Start tomorrow afresh.
    const to = new Date(now);
    to.setHours(24, 0, 0, 0);
    return { fromMs: from.getTime(), toMs: to.getTime() };
}
type Report = {
    lang: string;
    fromMs: number;
    toMs: number;
    measuredMs: number;
    known: number | null;
    saved: number;
    due: number;
};
export type StatsArgs = [
    base: string,
    scope: () => Promise<{ owner?: string; language?: string }>,
    token: () => Promise<string | undefined>,
    signal: AbortSignal,
];

export class StatsAccessError extends Error {
    constructor(status: number) {
        super(
            status === 401
                ? 'Sign in to see personal stats.'
                : status === 403
                  ? 'Permission required to read stats.'
                  : 'Stats unavailable.'
        );
    }
}

export async function readStats<T>(
    path: (lang: string, day: { fromMs: number; toMs: number }) => string,
    ...[base, scope, token, signal]: StatsArgs
) {
    const snapshot = async () => {
        const { owner, language } = await scope();
        const lang = language?.split(/[-_]/)[0].toLowerCase();
        if (!owner) throw new StatsAccessError(401);
        return { owner, lang, ...localStatsDay() };
    };
    const start = await snapshot();
    const guard = async () => {
        if (signal.aborted || JSON.stringify(await snapshot()) !== JSON.stringify(start))
            throw Error('Refresh to see the current day and language.');
    };
    const bearer = await token();
    if (!bearer) throw new StatsAccessError(401);
    await guard();
    let lang = start.lang;
    // The shared roaming cache can outlive the previous account. Use the
    // same bearer for settings and the report and reject changes in flight.
    if (!lang) {
        const settings = await fetch(base + '/v2/settings', {
            headers: { Authorization: 'Bearer ' + bearer },
            signal,
            cache: 'no-store',
        });
        if (!settings.ok) throw new StatsAccessError(settings.status);
        const values = (await settings.json())?.settings;
        if (!values || typeof values !== 'object') throw Error('Settings unavailable.');
        const language = values.targetLanguage?.value;
        if (language != null && typeof language !== 'string') throw Error('Settings unavailable.');
        lang = String(language || 'ja')
            .split(/[-_]/)[0]
            .toLowerCase();
        await guard();
    }
    if (!/^[a-z]{2,8}$/.test(lang)) throw Error('Invalid study language.');
    const res = await fetch(base + path(lang, start), {
        headers: { Authorization: 'Bearer ' + bearer },
        signal,
        cache: 'no-store',
    });
    if (!res.ok) throw new StatsAccessError(res.status);
    const data: T = await res.json();
    await guard();
    return { owner: start.owner, lang, fromMs: start.fromMs, toMs: start.toMs, data };
}

export async function personalStats(...args: StatsArgs) {
    const { lang, fromMs, toMs, data } = await readStats<Report>(
        (code, day) => {
            const query = new URLSearchParams({ lang: code, fromMs: String(day.fromMs), toMs: String(day.toMs) });
            return '/v2/stats/personal?' + query;
        },
        ...args
    );
    if (
        data.lang !== lang ||
        data.fromMs !== fromMs ||
        data.toMs !== toMs ||
        ![data.measuredMs, data.saved, data.due, ...(data.known === null ? [] : [data.known])].every(
            (n) => Number.isSafeInteger(n) && n >= 0
        )
    )
        throw Error('Stats unavailable.');
    return data;
}
