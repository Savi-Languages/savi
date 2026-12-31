import type { ClipNote } from './clip-notes';

export function clipDiff(previous: ClipNote, next: ClipNote) {
    const changes: { label: string; before?: string; after?: string }[] = [];
    const compare = (label: string, before?: string, after?: string) => {
        if (before !== after) changes.push({ label, before, after });
    };
    compare('Format', previous.format, next.format);
    compare('Text', previous.text, next.text);
    compare('Word', previous.word, next.word);
    compare('Meaning', previous.definition, next.definition);
    if (JSON.stringify(previous.tags) !== JSON.stringify(next.tags)) {
        changes.push({ label: 'Tags', before: previous.tags.join(', '), after: next.tags.join(', ') });
    }
    for (let i = 0; i < Math.max(previous.tracks.length, next.tracks.length); i++) {
        compare('Track ' + (i + 1), previous.tracks[i], next.tracks[i]);
    }
    const field = (note: ClipNote, name: string) =>
        Object.prototype.hasOwnProperty.call(note.fields, name) ? note.fields[name] : undefined;
    for (const key of new Set([...Object.keys(previous.fields), ...Object.keys(next.fields)])) {
        const side = key === 'Front' || key === 'Back';
        compare(side ? key : 'Custom field · ' + key, field(previous, key), field(next, key));
    }
    return changes;
}
