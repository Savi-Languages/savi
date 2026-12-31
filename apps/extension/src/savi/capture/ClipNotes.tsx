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
import { advanceClips, needsTarget, type Entry } from './clip-batch';
import ClipMatchChoice from './ClipMatchChoice';
import { ClipAttachments } from './ClipAttachments';
import { prepareMedia, type Slot, type ClipSources } from './clip-media';

export default function ClipNotes({
    draft,
    sources = {},
    send,
    close,
}: {
    draft: AnkiDialogState;
    sources?: ClipSources;
    send: (command: Command) => Promise<Change | true>;
    close: () => void;
}) {
    const [collection, setCollection] = useState('Clips');
    const [format, setFormat] = useState<Layout>('Sentence');
    const [front, setFront] = useState<'Text' | 'Word'>('Text');
    const [back, setBack] = useState<'Text' | 'Meaning'>('Meaning');
    const [separate, split] = useState(false);
    const [selected, select] = useState<Slot[]>([]);
    const [rows, setRows] = useState<Entry[]>([]);
    const [error, fail] = useState('');
    const [busy, lock] = useState(false);
    const stop = useRef(false);
    const running = useRef(false);
    function dismiss() {
        if (busy || running.current) return;
        // Closing a review discards the choices, never any saved notes.
        void send({ op: 'discard' }).catch(() => {
            // The parent may have already dropped the entire session.
        });
        close();
    }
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
            const media = await prepareMedia(sources, selected, notes.length);
            if (stop.current) return;
            const entries = notes.map((note) => ({ note: media.length ? { ...note, media } : note }));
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
    const ready = rows.some((r) => r.offer && !r.saved && !needsTarget(r));
    return (
        <Dialog open fullWidth maxWidth="sm" onClose={dismiss}>
            <DialogTitle>Soak clip notes</DialogTitle>
            <DialogContent sx={{ overflowWrap: 'anywhere' }}>
                <Stack spacing={2} sx={{ pt: 1 }}>
                    <Typography>
                        Saved on this device in the signed-in Soak profile. Nothing is sent to Anki. Updating a note
                        keeps its review history.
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
                            <ClipAttachments
                                sources={sources}
                                selected={selected}
                                select={select}
                                busy={busy}
                                split={separate}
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
                                        <ClipMatchChoice
                                            row={rows[index]}
                                            busy={busy}
                                            choose={(target, asNew) =>
                                                setRows((old) =>
                                                    old.map((row, i) => (i === index ? { ...row, target, asNew } : row))
                                                )
                                            }
                                        />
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
                <Button onClick={dismiss} disabled={busy}>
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
                                {pending || rows.some(needsTarget)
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
