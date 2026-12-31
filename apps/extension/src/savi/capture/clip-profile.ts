// Legacy browser versions do not expose storage.getKeys().
export async function clipStorageKeys() {
    const local = browser.storage.local;
    const storage = local as typeof local & { getKeys?: () => Promise<string[]> };
    return storage.getKeys ? storage.getKeys() : Object.keys(await local.get(null));
}

export function watchClipOwner(owner: string, close: () => void) {
    const events = typeof browser === 'undefined' ? undefined : browser.storage?.onChanged;
    if (!events) return;
    const change = (changes: Record<string, { newValue?: unknown }>, area: string) => {
        if (area !== 'local' || !changes.saviAccount) return;
        const next = changes.saviAccount.newValue as { userId?: string } | undefined;
        // Refreshing the same account must not discard an unsaved draft.
        if (next?.userId !== owner) close();
    };
    events.addListener(change);
    return () => events.removeListener(change);
}
