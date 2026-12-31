import type { Change, ClipNote, Command } from './clip-notes';

export type Entry = {
    note: ClipNote;
    offer?: Change;
    saved?: boolean;
    failed?: boolean;
    asNew?: boolean;
    target?: string;
};

export const needsTarget = (row: Entry) => (row.offer?.matches?.length ?? 0) > 1 && !row.asNew && !row.target;
type Send = (command: Command) => Promise<Change | true>;

export async function advanceClips(
    rows: Entry[],
    action: 'preview' | 'save' | 'refresh',
    send: Send,
    paused: () => boolean,
    update: (before: Entry, after: Entry) => void
) {
    for (const row of rows) {
        if (paused()) break;
        if (row.saved) continue;
        if (action === 'save') {
            if (!row.offer || needsTarget(row)) continue;
            let saved = false;
            try {
                saved =
                    (await send({
                        op: 'write',
                        ticket: row.offer.ticket,
                        asNew: !!row.asNew,
                        ...(row.target && { target: row.target }),
                    })) === true;
            } catch {
                // Keep the original ticket in case the response was lost after the write.
            }
            update(row, { ...row, saved, failed: !saved });
            continue;
        }
        if (action === 'preview' && row.offer) continue;
        // Copies are stored under the ticket ID. A fresh ticket could create a second copy.
        if (action === 'refresh' && (!row.failed || !row.offer || row.asNew)) continue;
        try {
            // Only the choice crosses the page-facing bridge. The original
            // capture is already held by the controller for this session.
            const { media, ...note } = row.note;
            const offer = await send({
                op: 'preview',
                note,
                replace: row.offer?.ticket,
                ...(media?.length && { attachments: media.map((item) => item.slot) }),
            });
            if (!offer || offer === true) throw Error('Preview unavailable.');
            update(row, { note: row.note, offer });
        } catch {
            update(row, { ...row, failed: true });
        }
    }
}
