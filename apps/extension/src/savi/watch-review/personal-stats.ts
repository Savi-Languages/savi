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
export async function personalStats(
    base: string,
    scope: () => Promise<{ owner?: string; language?: string }>,
    token: () => Promise<string | undefined>,
    signal: AbortSignal
) {
    const snapshot = async () => {
        const { owner, language } = await scope();
        const lang = language?.split(/[-_]/)[0].toLowerCase();
        if (!owner) throw Error('Sign in to see personal stats.');
        return { owner, lang, ...localStatsDay() };
    };
    const start = await snapshot();
    const guard = async () => {
        if (signal.aborted || JSON.stringify(await snapshot()) !== JSON.stringify(start))
            throw Error('Refresh to see the current day and language.');
    };
    const bearer = await token();
    if (!bearer) throw Error('Sign in to see personal stats.');
    await guard();
    let lang = start.lang;
    // The shared roaming cache can outlive the previous account. Use the
    // same bearer for settings and the report and reject changes in flight.
    if (!lang) {
        const settings = await fetch(base + '/v2/settings', { headers: { Authorization: 'Bearer ' + bearer }, signal });
        if (!settings.ok) throw Error('Settings unavailable.');
        const values = (await settings.json())?.settings;
        if (!values || typeof values !== 'object') throw Error('Settings unavailable.');
        const language = values.targetLanguage?.value;
        if (language != null && typeof language !== 'string') throw Error('Settings unavailable.');
        lang = String(language || 'ja')
            .split(/[-_]/)[0]
            .toLowerCase();
        await guard();
    }
    const query = new URLSearchParams({ lang, fromMs: String(start.fromMs), toMs: String(start.toMs) });
    const res = await fetch(base + '/v2/stats/personal?' + query, {
        headers: { Authorization: 'Bearer ' + bearer },
        signal,
    });
    if (!res.ok) throw Error('Stats unavailable.');
    const data: Report = await res.json();
    await guard();
    if (
        data.lang !== lang ||
        data.fromMs !== start.fromMs ||
        data.toMs !== start.toMs ||
        ![data.measuredMs, data.saved, data.due, ...(data.known === null ? [] : [data.known])].every(
            (n) => Number.isSafeInteger(n) && n >= 0
        )
    )
        throw Error('Stats unavailable.');
    return data;
}
