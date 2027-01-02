import AutoPauseContext from './auto-pause-context';
import type { SubtitleModel } from './model';
import { SubtitleCollection } from './subtitle-collection';

function cue(start: number, end: number): SubtitleModel {
    return { start, end, originalStart: start, originalEnd: end, text: '', track: 0 };
}

function observer(...subtitles: SubtitleModel[]) {
    const collection = new SubtitleCollection<SubtitleModel>({});
    collection.setSubtitles(subtitles);
    const context = new AutoPauseContext();
    const stop = jest.fn();
    context.onWillStopShowing = stop;
    const sample = (now: number, duration = 3000) =>
        context.observeEnd(now, duration, (start, end) => collection.subtitlesIn(start, end));
    return { context, sample, stop };
}

it('uses the source clock for the tail and catches short adjacent cues', () => {
    const first = cue(100, 1000);
    const next = cue(1000, 1140);
    const { sample, stop } = observer(first, next);
    sample(950);
    sample(950);
    sample(999);
    expect(stop).not.toHaveBeenCalled();
    sample(1000);
    sample(1000);
    sample(1339);
    expect(stop.mock.calls).toEqual([[first]]);
    sample(1340);
    expect(stop.mock.calls).toEqual([[first], [next]]);
});

it('keeps only the available gap when repeating across tracks', () => {
    const line = cue(100, 1000);
    const translation = { ...cue(1010, 2500), track: 1 };
    const { context, sample, stop } = observer(line, translation, cue(1070, 2200));
    context.seekTo(context.repeatStart(line));
    sample(1069);
    expect(stop).not.toHaveBeenCalled();
    sample(1070);
    sample(1200);
    expect(stop.mock.calls).toEqual([[line]]);
});

it('keeps the whole original line when the next subtitle overlaps', () => {
    const line = cue(100, 1000);
    const { sample, stop } = observer(line, cue(940, 1900));
    sample(900);
    sample(999);
    expect(stop).not.toHaveBeenCalled();
    sample(1000);
    expect(stop.mock.calls).toEqual([[line]]);
});

it('detects the padded end when clock samples miss the nominal cue end', () => {
    const line = cue(100, 1000);
    const { sample, stop } = observer(line);
    sample(700);
    sample(1250);
    expect(stop.mock.calls).toEqual([[line]]);
});

it('repeats the chosen subtitle without dispatching another cue in its pre-roll', () => {
    const first = cue(620, 900);
    const repeated = cue(1000, 1800);
    const { context, sample, stop } = observer(first, repeated);
    const start = jest.fn();
    context.onStartedShowing = start;
    expect(context.repeatStart(cue(100, 500))).toBe(0);
    expect(context.repeatStart(repeated)).toBe(650);
    context.seekTo(650);
    context.startedShowing(first);
    sample(1100, 1850);
    context.startedShowing(repeated);
    sample(1849, 1850);
    expect(start.mock.calls).toEqual([[repeated]]);
    expect(stop).not.toHaveBeenCalled();
    sample(1850, 1850);
    expect(stop.mock.calls).toEqual([[repeated]]);
});

it('discards crossed cues when seeking, including landing in an earlier cue tail', () => {
    const first = cue(100, 1000);
    const next = cue(1500, 2000);
    const { context, sample, stop } = observer(first, next);
    sample(900);
    context.seekTo(1100);
    sample(1300);
    expect(stop).not.toHaveBeenCalled();
    sample(2150);
    context.seekTo(2300);
    sample(2350);
    expect(stop).not.toHaveBeenCalled();
});

it('drops the repeat target when an explicit seek leaves the pre-roll', () => {
    const repeated = cue(1000, 1800);
    const later = cue(1900, 2500);
    const { context, sample, stop } = observer(repeated, later);
    context.repeatStart(repeated);
    context.seekTo(2300);
    sample(2700);
    expect(stop.mock.calls).toEqual([[later]]);
});
