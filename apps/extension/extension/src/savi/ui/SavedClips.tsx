import { useEffect, useState } from 'react';
import { Button, Dialog, DialogTitle, DialogContent, DialogActions, Stack, Typography } from '@mui/material';
import { storedAccount } from '../account';
import type { Stored } from '../clip-notes';

export default function SavedClips() {
    const [open, toggle] = useState(false);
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
                const notes = Object.values(rows) as Stored[];
                setItems(notes);
                show(notes.length ? '' : 'No clip notes on this device yet.');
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
                        <Stack key={revision} sx={{ mb: 2 }}>
                            <Typography variant="subtitle2">
                                {note.collection} · {note.format} · {revision.slice(0, 8)}
                            </Typography>
                            <Typography variant="caption">
                                {source} · {note.start}–{note.end} ms
                            </Typography>
                            {Object.entries(note.fields).map(([k, v]) => (
                                <Typography key={k}>
                                    {k} · {v}
                                </Typography>
                            ))}
                            <Typography>{note.text}</Typography>
                            <Typography>
                                {note.word} {note.definition}
                            </Typography>
                            <Typography>{note.tags.join(', ')}</Typography>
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
