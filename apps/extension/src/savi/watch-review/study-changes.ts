export const STUDY_CHANGED_KEY = 'saviStudyChanged';

// Other extension pages need a reason to refetch, never the word or account.
export async function notifyStudyChange() {
    try {
        await browser.storage.local.set({ [STUDY_CHANGED_KEY]: crypto.randomUUID() });
    } catch {
        // The write already succeeded. A focus or manual refresh still works.
    }
}
