export const guidance = {
    capture: 'Check the recording status first. Use the toolbar Record button to grant tab audio permission.',
    subtitles: 'Turn on captions on the video, then reopen the track picker. You can also load a local subtitle file.',
    dictionary: 'Check your dictionaries in Settings and retry the selected word.',
    connection: 'Check the connection and sign-in in Settings, then retry.',
    save: 'Check Saved or the export destination before retrying the original selection.',
    files: 'Reselect the original media and subtitle files together. File permission may have expired.',
    update: 'The update could not finish. Keep this tab open and retry when connected.',
};
export type Problem = keyof typeof guidance;
export const problemCodes = Object.keys(guidance) as Problem[];

export function report(version: string, codes: readonly Problem[]) {
    return JSON.stringify(
        {
            version: /^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(version) ? version : 'unavailable',
            categories: problemCodes.filter((c) => codes.includes(c)),
        },
        null,
        2
    );
}

export async function copyReport(version: string, codes: readonly Problem[]) {
    try {
        await navigator.clipboard.writeText(report(version, codes));
        return true;
    } catch {
        return false;
    }
}

type FileStamp = Pick<File, 'name' | 'size' | 'lastModified'>;
async function identity(files: FileStamp[]) {
    const bytes = new TextEncoder().encode(JSON.stringify(files.map((f) => [f.name, f.size, f.lastModified])));
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest)).join('.');
}
const resumeKey = 'soak.update.resume';
export async function checkpoint(files: FileStamp[], ms: number, flatten: boolean) {
    sessionStorage.removeItem(resumeKey);
    if (!files.length || !Number.isFinite(ms) || ms < 0) return;
    sessionStorage.setItem(resumeKey, JSON.stringify({ key: await identity(files), ms, flatten, at: Date.now() }));
}

export async function readCheckpoint(files: FileStamp[]) {
    try {
        const entry = JSON.parse(sessionStorage.getItem(resumeKey) ?? 'null');
        if (
            !entry ||
            !Number.isFinite(entry.ms) ||
            entry.ms < 0 ||
            !Number.isFinite(entry.at) ||
            Date.now() - entry.at > 86400000 ||
            entry.at > Date.now() ||
            entry.key !== (await identity(files))
        )
            return;
        sessionStorage.removeItem(resumeKey);
        return { ms: Number(entry.ms), flatten: entry.flatten === true };
    } catch {
        return;
    }
}
