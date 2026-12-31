import { Checkbox, FormControlLabel, Stack, Typography } from '@mui/material';
import { mediaSize, type ClipMedia, type ClipSources, type Slot } from './clip-media';

const title = (slot: Slot) => (slot === 'audio' ? 'Audio' : 'Image or video');

export function ClipAttachments({
    sources,
    selected,
    select,
    busy,
    split,
}: {
    sources: ClipSources;
    selected: Slot[];
    select: (next: Slot[]) => void;
    busy: boolean;
    split: boolean;
}) {
    if (!sources.audio && !sources.image) return null;
    return (
        <Stack spacing={0.5}>
            <Typography variant="subtitle2">Optional attachments</Typography>
            <Typography variant="body2" color="text.secondary">
                Choose media you have permission to keep. Up to 2 MiB each and 4 MiB per batch.
                {split && ' Each selected line will get the same attachment.'}
            </Typography>
            {(['audio', 'image'] as const).map((slot) => {
                const source = sources[slot];
                if (!source) return null;
                const expired = source.error !== undefined;
                const checked = selected.includes(slot);
                return (
                    <FormControlLabel
                        key={slot}
                        control={
                            <Checkbox
                                checked={checked}
                                disabled={busy || (expired && !checked)}
                                onChange={(_, value) =>
                                    select(value ? [...selected, slot] : selected.filter((s) => s !== slot))
                                }
                            />
                        }
                        label={
                            title(slot) +
                            (expired
                                ? ' unavailable. Reopen the clip to retry.'
                                : ' · ' + source.extension.toUpperCase())
                        }
                    />
                );
            })}
        </Stack>
    );
}

export function ClipMediaPreview({ media }: { media: ClipMedia[] }) {
    return (
        <Stack spacing={1} sx={{ minWidth: 0 }}>
            {media.map(({ slot, mime, base64 }) => {
                const src = 'data:' + mime + ';base64,' + base64;
                const type = slot === 'audio' ? 'Audio' : mime.startsWith('video/') ? 'Video' : 'Screenshot';
                const label =
                    type +
                    ' · ' +
                    mime.split('/')[1].toUpperCase() +
                    ' · ' +
                    Math.ceil(mediaSize(base64) / 1024) +
                    ' KiB';
                return (
                    <Stack key={slot} spacing={0.5}>
                        <Typography variant="caption">{label}</Typography>
                        {slot === 'audio' ? (
                            <audio
                                aria-label="Clip audio"
                                controls
                                preload="none"
                                src={src}
                                style={{ width: '100%' }}
                            />
                        ) : mime.startsWith('video/') ? (
                            <video
                                aria-label="Clip video"
                                controls
                                playsInline
                                preload="none"
                                src={src}
                                style={{ maxHeight: 240, maxWidth: '100%' }}
                            />
                        ) : (
                            <img
                                alt="Clip screenshot"
                                loading="lazy"
                                src={src}
                                style={{
                                    alignSelf: 'flex-start',
                                    objectFit: 'contain',
                                    maxHeight: 180,
                                    maxWidth: '100%',
                                    borderRadius: 4,
                                }}
                            />
                        )}
                    </Stack>
                );
            })}
        </Stack>
    );
}
