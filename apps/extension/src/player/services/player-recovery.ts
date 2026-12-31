export const guidance = {
    capture: 'Check the recording status first. Use the toolbar Record button to grant tab audio permission.',
    subtitles: 'Turn on captions on the video, then reopen the track picker. You can also load a local subtitle file.',
    dictionary: 'Check your dictionaries in Settings and retry the selected word.',
    connection: 'Check the connection and sign-in in Settings, then retry.',
    save: 'Check Saved or the export destination before retrying the original selection.',
};
export type Problem = keyof typeof guidance;
export const problemCodes = Object.keys(guidance) as Problem[];

export const recoveryActions: Record<Problem, string> = {
    capture: 'Check recording status',
    subtitles: 'Open track picker',
    dictionary: 'Open dictionaries',
    connection: 'Open connection settings',
    save: 'Open clip notes',
};

export const subtitleFormats = ['.srt', '.ass', '.vtt', '.sup', '.dfxp', '.ttml2'];

export function report(version: string, codes: readonly Problem[]) {
    return JSON.stringify(
        {
            version:
                typeof version === 'string' && /^\d{1,6}(?:\.\d{1,6}){1,3}$/.test(version) ? version : 'unavailable',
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
