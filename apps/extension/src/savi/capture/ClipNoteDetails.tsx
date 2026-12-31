import { Stack, Typography } from '@mui/material';
import type { ClipNote } from './clip-notes';
import { ClipMediaPreview } from './ClipAttachments';

export default function ClipNoteDetails({
    note,
    source,
    revision,
}: {
    note: ClipNote;
    source?: string;
    revision?: string;
}) {
    const { Front, Back, ...custom } = note.fields;
    const shown = (value: string) => !value || value === Front || value === Back;
    return (
        <Stack spacing={0.5} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
            <Typography variant="subtitle2">
                {note.collection} · {note.format}
                {revision && ' · ' + revision.slice(0, 8)}
            </Typography>
            <Typography variant="caption" color="text.secondary">
                {source && source + ' · '}Track {note.track + 1} · {note.start}–{note.end} ms
            </Typography>
            <Stack spacing={0.5} sx={{ borderLeft: 2, borderColor: 'primary.main', pl: 1.5, py: 0.5 }}>
                <Typography>Front · {Front}</Typography>
                <Typography>Back · {Back}</Typography>
            </Stack>
            {!shown(note.text) && <Typography variant="body2">Text · {note.text}</Typography>}
            {!shown(note.word) && <Typography variant="body2">Word · {note.word}</Typography>}
            {!shown(note.definition) && <Typography variant="body2">Meaning · {note.definition}</Typography>}
            {Object.entries(custom).map(([key, value]) => (
                <Typography key={key} variant="body2">
                    {key} · {value}
                </Typography>
            ))}
            {note.tracks.map(
                (line, i) =>
                    line && (
                        <Typography key={i} variant="body2">
                            Track {i + 1} · {line}
                        </Typography>
                    )
            )}
            {note.tags.length > 0 && (
                <Typography color="text.secondary" variant="body2">
                    Tags · {note.tags.join(', ')}
                </Typography>
            )}
            {!!note.media?.length && <ClipMediaPreview media={note.media} />}
        </Stack>
    );
}
