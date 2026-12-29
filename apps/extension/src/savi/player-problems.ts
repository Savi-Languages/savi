import { problemCodes, type Problem } from '@/player/services/player-recovery';

const key = (code: Problem) => 'soak.problem.' + code;

export function noteProblem(code: Problem) {
    if (!problemCodes.includes(code)) return;
    try {
        void browser.storage.local.set({ [key(code)]: Date.now() }).catch(() => {});
    } catch {
        // The extension may be reloading while a content script finishes.
    }
}

export async function recentProblems() {
    const values = await browser.storage.local.get(problemCodes.map(key));
    const now = Date.now();
    return problemCodes
        .filter((code) => {
            const time = values[key(code)];
            return typeof time === 'number' && time <= now && now - time < 7 * 86400000;
        })
        .sort((a, b) => Number(values[key(b)]) - Number(values[key(a)]));
}

export async function dismissProblems(codes: Problem[]) {
    const keys = problemCodes.filter((code) => codes.includes(code)).map(key);
    if (keys.length) await browser.storage.local.remove(keys);
}
