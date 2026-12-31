import { useEffect, useState } from 'react';
import ClipNoteDetails from './ClipNoteDetails';
import { Button, Dialog, DialogTitle, DialogContent, DialogActions, Stack, Typography } from '@mui/material';
import { storedAccount } from '../account';
import { isStoredClip, type Stored } from './clip-notes';

export default function SavedClips({ open, toggle }: { open: boolean; toggle: (open: boolean) => void }) {
    const [items, setItems] = useState<Stored[]>([]);
    const [status, show] = useState('');
    useEffect(() => {
        if (!open) return;
        let version = 0;
        const load = async () => {
            const query = ++version;
            setItems([]);
            show('Loading…');
            try {
                const owner = (await storedAccount())?.userId;
                if (query !== version) return;
                if (!owner) {
                    show('Sign in to see your notes.');
                    return;
                }
                const prefix = 'soak.clip.[' + JSON.stringify(owner) + ',';
                const local = browser.storage.local;
                const withKeys = local as typeof local & { getKeys?: () => Promise<string[]> };
                const keys = withKeys.getKeys ? await withKeys.getKeys() : Object.keys(await local.get(null));
                const rows = await local.get(keys.filter((k) => k.startsWith(prefix)));
                if ((await storedAccount())?.userId !== owner || query !== version) return;
                const notes: Stored[] = [];
                for (const [key, value] of Object.entries(rows)) {
                    if (isStoredClip(owner, key, value)) notes.push(value);
                }
                setItems(notes);
                if (notes.length !== Object.keys(rows).length) {
                    show(
                        notes.length
                            ? 'Some clip notes could not be read. Your other notes are still available.'
                            : 'Could not read the saved clip notes on this device.'
                    );
                } else {
                    show(notes.length ? '' : 'No clip notes on this device yet.');
                }
            } catch {
                if (query === version) show('Reopen to retry loading your notes.');
            }
        };
        const refresh = (changes: Record<string, unknown>) => {
            if (Object.keys(changes).some((k) => k === 'saviAccount' || k.startsWith('soak.clip.'))) void load();
        };
        browser.storage.onChanged.addListener(refresh);
        void load();
        return () => {
            version++;
            browser.storage.onChanged.removeListener(refresh);
        };
    }, [open]);
    const close = () => {
        setItems([]);
        toggle(false);
    };
    return (
        <>
            <Button fullWidth onClick={() => toggle(true)}>
                My clip notes
            </Button>
            <Dialog open={open} onClose={close} fullWidth>
                <DialogTitle>My clip notes</DialogTitle>
                <DialogContent sx={{ overflowWrap: 'anywhere' }}>
                    <Typography role="status">{status}</Typography>
                    {items.map(({ note, source, revision }) => (
                        <Stack key={revision} sx={{ mb: 2, pb: 2, borderBottom: 1, borderColor: 'divider' }}>
                            <ClipNoteDetails note={note} source={source} revision={revision} />
                        </Stack>
                    ))}
                </DialogContent>
                <DialogActions>
                    <Button onClick={close}>Close</Button>
                </DialogActions>
            </Dialog>
        </>
    );
}
