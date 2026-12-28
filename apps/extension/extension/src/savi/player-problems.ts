import { problemCodes, type Problem } from '@project/common/app/services/player-recovery';

const key = (code: Problem) => 'soak.problem.' + code;

export function noteProblem(code: Problem) {
    try {
        void browser.storage.local.set({ [key(code)]: Date.now() }).catch(() => {});
    } catch {
        // The extension may be reloading while a content script finishes.
    }
}

export async function recentProblems() {
    const values = await browser.storage.local.get(problemCodes.map(key));
    return problemCodes
        .filter((code) => {
            const time = values[key(code)];
            return typeof time === 'number' && time <= Date.now() && Date.now() - time < 7 * 86400000;
        })
        .sort((a, b) => Number(values[key(b)]) - Number(values[key(a)]));
}

export function dismissProblems(codes: Problem[]) {
    return browser.storage.local.remove(codes.map(key));
}
