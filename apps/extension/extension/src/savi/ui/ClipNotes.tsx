import { useEffect, useRef, useState } from 'react';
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
import type { AnkiDialogState } from '@project/common/components/AnkiDialog';
import { mapClips, type Layout, type ClipNote, type Change, type Command } from '../clip-notes';

type Entry = { note: ClipNote; offer: Change; saved?: boolean; failed?: boolean; asNew?: boolean };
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
            const result: Entry[] = [];
            for (const note of notes) {
                if (stop.current) return;
                const offer = await send({ op: 'preview', note });
                if (offer === true || !offer) throw Error('Sign in and reopen the clip.');
                result.push({ note, offer });
            }
            setRows(result);
        });
    }
    function save() {
        void run(async () => {
            for (const row of rows) {
                if (stop.current) break;
                if (row.saved) continue;
                let saved = false;
                try {
                    saved = (await send({ op: 'write', ticket: row.offer.ticket, asNew: !!row.asNew })) === true;
                } catch {
                    saved = false;
                }
                setRows((old) => old.map((r) => (r === row ? { ...row, saved, failed: !saved } : r)));
            }
        });
    }
    const done = rows.filter((r) => r.saved).length;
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
            <DialogContent>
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
                            {rows.map(({ offer, note, saved, failed, asNew }) => (
                                <Stack key={offer.ticket}>
                                    <Typography>
                                        {note.collection} · {note.format} · {note.start}–{note.end} ms
                                    </Typography>
                                    <Typography>Text · {note.text}</Typography>
                                    <Typography>
                                        Word · {note.word} · {note.definition}
                                    </Typography>
                                    {note.tracks.map(
                                        (line, i) =>
                                            line && (
                                                <Typography key={i}>
                                                    Track {i + 1} · {line}
                                                </Typography>
                                            )
                                    )}
                                    <Typography>Tags · {note.tags.join(', ')}</Typography>
                                    {Object.entries(note.fields).map(([key, value]) => (
                                        <Typography key={key}>
                                            {key} · {value}
                                        </Typography>
                                    ))}
                                    {saved ? (
                                        <Typography>Saved</Typography>
                                    ) : (
                                        offer.duplicate && (
                                            <TextField
                                                select
                                                label={
                                                    'Match ' +
                                                    offer.id +
                                                    ' · ' +
                                                    (offer.changes.join(', ') || 'unchanged')
                                                }
                                                value={asNew ? 'new' : 'update'}
                                                disabled={busy || failed}
                                                onChange={(e) =>
                                                    setRows((old) =>
                                                        old.map((row) =>
                                                            row.offer.ticket === offer.ticket
                                                                ? { ...row, asNew: e.target.value === 'new' }
                                                                : row
                                                        )
                                                    )
                                                }
                                            >
                                                <MenuItem value="update">Update existing note</MenuItem>
                                                <MenuItem value="new">Create a separate note</MenuItem>
                                            </TextField>
                                        )
                                    )}
                                    {failed && (
                                        <Typography role="alert">
                                            Could not confirm. Retry or reopen this clip to check for changes.
                                        </Typography>
                                    )}
                                </Stack>
                            ))}
                        </>
                    )}
                    {error && <Typography role="alert">{error}</Typography>}
                </Stack>
            </DialogContent>
            <DialogActions>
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
                    done < rows.length && (
                        <Button onClick={save}>
                            {done || rows.some((r) => r.failed) ? 'Resume and retry' : 'Save to Soak'}
                        </Button>
                    )
                )}
            </DialogActions>
        </Dialog>
    );
}
