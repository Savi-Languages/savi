import { MenuItem, Stack, TextField, Typography } from '@mui/material';
import { clipDiff } from './clip-diff';
import type { Entry } from './clip-batch';

export default function ClipMatchChoice({
    row,
    busy,
    choose,
}: {
    row: Entry;
    busy: boolean;
    choose: (target: string | undefined, asNew: boolean) => void;
}) {
    const { note, offer, failed, target, asNew } = row;
    if (!offer?.duplicate) return null;
    const matches = offer.matches ?? [];
    const selected = matches.find((item) => item.id === target) ?? (matches.length === 1 ? matches[0] : undefined);
    const changes = selected ? clipDiff(selected.note, note) : [];
    const multiple = matches.length > 1;
    return (
        <Stack spacing={1.25} sx={{ minWidth: 0 }}>
            <Typography variant="body2">
                {multiple ? matches.length + ' saved notes match this cue.' : 'Match ' + offer.id}
            </Typography>
            <TextField
                select
                size="small"
                id={'match-' + offer.ticket}
                label="Duplicate action"
                value={asNew ? 'new' : (selected?.id ?? (multiple ? '' : 'primary'))}
                disabled={busy || failed}
                onChange={(e) =>
                    choose(e.target.value === 'new' ? undefined : e.target.value, e.target.value === 'new')
                }
                sx={{ minWidth: 0, '& .MuiSelect-select': { whiteSpace: 'normal', overflowWrap: 'anywhere' } }}
            >
                {multiple && (
                    <MenuItem value="" disabled>
                        Choose a note to update
                    </MenuItem>
                )}
                {multiple ? (
                    matches.map((match) => (
                        <MenuItem
                            key={match.id}
                            value={match.id}
                            sx={{ maxWidth: '85vw', whiteSpace: 'normal', overflowWrap: 'anywhere' }}
                        >
                            {match.id === 'primary' ? 'Original' : 'Copy'} · {match.revision.slice(0, 8)} ·{' '}
                            {match.note.text.slice(0, 70)}
                        </MenuItem>
                    ))
                ) : (
                    <MenuItem value={selected?.id ?? 'primary'}>Update existing note</MenuItem>
                )}
                <MenuItem value="new">Create a separate note</MenuItem>
            </TextField>
            {asNew ? (
                <Typography variant="body2">All saved notes will stay unchanged.</Typography>
            ) : multiple && !selected ? (
                <Typography variant="body2" role="status">
                    Choose a note or create a separate copy. This row will wait until you decide.
                </Typography>
            ) : selected ? (
                <>
                    <Typography variant="body2">Saved · {selected.note.text}</Typography>
                    {selected.attachments?.map((slot) => (
                        <Typography key={slot} variant="body2">
                            {slot === 'audio' ? 'Saved audio' : 'Saved image or video'}
                            {note.media?.some((file) => file.slot === slot) ? ' will be replaced.' : ' will be kept.'}
                        </Typography>
                    ))}
                    {!changes.length && <Typography variant="body2">No field changes.</Typography>}
                    {changes.map(({ label, before, after }) => (
                        <Stack key={label} spacing={0.25} sx={{ borderLeft: 2, borderColor: 'divider', pl: 1.5 }}>
                            <Typography variant="subtitle2">{label}</Typography>
                            <Typography variant="body2" color="text.secondary">
                                {before === undefined ? 'New field' : 'Before · ' + (before || '(empty)')}
                            </Typography>
                            <Typography variant="body2">
                                {after === undefined ? 'Will be removed' : 'After · ' + (after || '(empty)')}
                            </Typography>
                        </Stack>
                    ))}
                </>
            ) : (
                <Typography variant="body2">{offer.changes.join(', ') || 'unchanged'}</Typography>
            )}
        </Stack>
    );
}
