import { useEffect, useRef, useState } from 'react';
import ClipNoteDetails from './ClipNoteDetails';
import {
    Button,
    Checkbox,
    Dialog,
    DialogTitle,
    DialogContent,
    DialogActions,
    FormControlLabel,
    MenuItem,
    Stack,
    TextField,
    Typography,
} from '@mui/material';
import type { AnkiDialogState } from '@/ui/components/AnkiDialog';
import { mapClips, type Layout, type Change, type Command } from './clip-notes';
import { advanceClips, type Entry } from './clip-batch';

export default function ClipNotes({
    draft,
    send,
    close,
}: {
    draft: AnkiDialogState;
    send: (command: Command) => Promise<Change | true>;
    close: () => void;
}) {
    const [collection, setCollection] = useState('Clips');
    const [format, setFormat] = useState<Layout>('Sentence');
    const [front, setFront] = useState<'Text' | 'Word'>('Text');
    const [back, setBack] = useState<'Text' | 'Meaning'>('Meaning');
    const [separate, split] = useState(false);
    const [rows, setRows] = useState<Entry[]>([]);
    const [error, fail] = useState('');
    const [busy, lock] = useState(false);
    const stop = useRef(false);
    const running = useRef(false);
    useEffect(
        () => () => {
            stop.current = true;
        },
        []
    );
    async function run(action: () => Promise<void>) {
        if (running.current) return;
        running.current = true;
        stop.current = false;
        lock(true);
        fail('');
        try {
            await action();
        } catch (e) {
            fail(e instanceof Error ? e.message : 'Please reopen this clip and retry.');
        } finally {
            lock(false);
            running.current = false;
        }
    }
    function preview() {
        void run(async () => {
            const notes = mapClips(
                {
                    word: draft.word,
                    text: draft.text,
                    definition: draft.definition,
                    subtitle: draft.subtitle,
                    selected: draft.selectedSubtitles ?? [],
                    tags: draft.tags ?? [],
                    tracks: [draft.track1, draft.track2, draft.track3],
                    fields: draft.customFieldValues,
                    interval: draft.timestampInterval,
                },
                collection,
                format,
                separate,
                front,
                back
            );
            const entries = notes.map((note) => ({ note }));
            setRows(entries);
            await advance(entries, 'preview');
        });
    }
    function advance(entries: Entry[], action: 'preview' | 'save' | 'refresh') {
        return advanceClips(
            entries,
            action,
            send,
            () => stop.current,
            (before, after) => {
                setRows((old) => old.map((row) => (row === before ? after : row)));
            }
        );
    }
    const done = rows.filter((r) => r.saved).length;
    const pending = rows.some((r) => !r.offer);
    const ready = rows.some((r) => r.offer && !r.saved);
    return (
        <Dialog
            open
            fullWidth
            maxWidth="sm"
            onClose={() => {
                if (!busy) close();
            }}
        >
            <DialogTitle>Soak clip notes</DialogTitle>
            <DialogContent sx={{ overflowWrap: 'anywhere' }}>
                <Stack spacing={2} sx={{ pt: 1 }}>
                    <Typography>
                        Saved on this device in the signed-in Soak profile. Text and cue times only. No media, Anki
                        export or review changes.
                    </Typography>
                    {!rows.length ? (
                        <>
                            <TextField
                                label="Collection"
                                value={collection}
                                disabled={busy}
                                onChange={(e) => setCollection(e.target.value)}
                            />
                            <TextField
                                select
                                label="Format"
                                value={format}
                                disabled={busy}
                                onChange={(e) => {
                                    setFormat(e.target.value as Layout);
                                    setFront(e.target.value === 'Vocabulary' ? 'Word' : 'Text');
                                    setBack('Meaning');
                                }}
                            >
                                {['Sentence', 'Vocabulary'].map((x) => (
                                    <MenuItem key={x} value={x}>
                                        {x}
                                    </MenuItem>
                                ))}
                            </TextField>
                            <TextField
                                select
                                label="Front"
                                value={front}
                                disabled={busy}
                                onChange={(e) => setFront(e.target.value as typeof front)}
                            >
                                {['Text', 'Word'].map((x) => (
                                    <MenuItem key={x} value={x}>
                                        {x}
                                    </MenuItem>
                                ))}
                            </TextField>
                            <TextField
                                select
                                label="Back"
                                value={back}
                                disabled={busy}
                                onChange={(e) => setBack(e.target.value as typeof back)}
                            >
                                {['Text', 'Meaning'].map((x) => (
                                    <MenuItem key={x} value={x}>
                                        {x}
                                    </MenuItem>
                                ))}
                            </TextField>
                            <FormControlLabel
                                label="One note per selected subtitle"
                                control={<Checkbox disabled={busy} checked={separate} onChange={(_, v) => split(v)} />}
                            />
                        </>
                    ) : (
                        <>
                            <Typography role="status">
                                {done} of {rows.length} saved
                            </Typography>
                            {rows.map(({ offer, note, saved, failed, asNew }, index) => (
                                <Stack
                                    key={offer?.ticket ?? index}
                                    spacing={1.5}
                                    sx={{ pb: 2, borderBottom: 1, borderColor: 'divider' }}
                                >
                                    <ClipNoteDetails note={note} />
                                    {saved ? (
                                        <Typography>Saved</Typography>
                                    ) : (
                                        offer?.duplicate && (
                                            <>
                                                <Typography variant="body2">
                                                    Match {offer.id} · {offer.changes.join(', ') || 'unchanged'}
                                                </Typography>
                                                <TextField
                                                    select
                                                    size="small"
                                                    id={'match-' + offer.ticket}
                                                    label="Duplicate action"
                                                    value={asNew ? 'new' : 'update'}
                                                    disabled={busy || failed}
                                                    onChange={(e) =>
                                                        setRows((old) =>
                                                            old.map((row) =>
                                                                row.offer?.ticket === offer.ticket
                                                                    ? { ...row, asNew: e.target.value === 'new' }
                                                                    : row
                                                            )
                                                        )
                                                    }
                                                >
                                                    <MenuItem value="update">Update existing note</MenuItem>
                                                    <MenuItem value="new">Create a separate note</MenuItem>
                                                </TextField>
                                            </>
                                        )
                                    )}
                                    {!offer ? (
                                        <Typography role={failed ? 'alert' : 'status'}>
                                            {failed
                                                ? 'Preview failed. Retry this line before saving it.'
                                                : 'Waiting for preview.'}
                                        </Typography>
                                    ) : (
                                        failed && (
                                            <>
                                                <Typography role="alert">
                                                    Could not confirm. Retry to check whether this note was saved.
                                                </Typography>
                                                {!asNew && (
                                                    <Button
                                                        disabled={busy}
                                                        onClick={() =>
                                                            void run(() => advance([rows[index]], 'refresh'))
                                                        }
                                                    >
                                                        Check latest match
                                                    </Button>
                                                )}
                                            </>
                                        )
                                    )}
                                </Stack>
                            ))}
                        </>
                    )}
                    {error && <Typography role="alert">{error}</Typography>}
                </Stack>
            </DialogContent>
            <DialogActions sx={{ flexWrap: 'wrap' }}>
                <Button onClick={close} disabled={busy}>
                    {done ? 'Close' : 'Cancel'}
                </Button>
                {busy ? (
                    <Button
                        onClick={() => {
                            stop.current = true;
                        }}
                    >
                        Pause
                    </Button>
                ) : !rows.length ? (
                    <Button onClick={preview}>Preview notes</Button>
                ) : (
                    <>
                        {pending && (
                            <Button onClick={() => void run(() => advance(rows, 'preview'))}>Preview remaining</Button>
                        )}
                        {ready && (
                            <Button onClick={() => void run(() => advance(rows, 'save'))}>
                                {pending
                                    ? 'Save previewed notes'
                                    : done || rows.some((r) => r.failed)
                                      ? 'Resume and retry'
                                      : 'Save to Soak'}
                            </Button>
                        )}
                    </>
                )}
            </DialogActions>
        </Dialog>
    );
}
