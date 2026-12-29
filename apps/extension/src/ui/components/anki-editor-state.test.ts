import { editorSelection, recordedInterval, snapshotEditorFields } from '@/ui/components/anki-editor-state';

const first = { text: 'one', track: 0, start: 400, end: 1100, originalStart: 400, originalEnd: 1100 };
const second = { text: 'two', track: 1, start: 1200, end: 1800, originalStart: 1200, originalEnd: 1800 };
const card = { subtitle: first, surroundingSubtitles: [first, second] };

it('keeps the entire recording from time zero when selecting cues for the editor', () => {
    const selection = editorSelection(card, recordedInterval({ start: 0, end: 2000 }));
    expect(selection.timestampInterval).toEqual([0, 2000]);
    expect(selection.selectedSubtitles).toEqual([first, second]);
    expect(selection).toMatchObject({ track1: 'one', track2: 'two', track3: '' });
});

it('uses cue text for old snapshots and the mined cue interval when audio timing is incomplete', () => {
    const selection = editorSelection(card, recordedInterval({ start: 0 }));
    expect(selection.timestampInterval).toEqual([400, 1100]);
    expect(selection.selectedSubtitles).toEqual([first]);
    expect(selection).toMatchObject({ track1: 'one', track2: '', track3: '' });
    expect(recordedInterval({ start: 1200, end: 1800 })).toEqual([1200, 1800]);
});

it('round-trips edits, cleared tracks and removed tags while retaining the selected cues', () => {
    const edits = { track1: 'edited', track2: '', track3: 'extra', tags: [] };
    const snapshot = snapshotEditorFields(edits);
    expect(snapshot).toEqual(edits);
    const selection = editorSelection(card, [0, 2000], snapshot);
    expect(selection).toMatchObject({ ...edits, selectedSubtitles: [first, second] });
    const tags = ['custom'];
    const saved = snapshotEditorFields({ ...edits, tags });
    tags.push('added after recording');
    expect(saved.tags).toEqual(['custom']);
});
